import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { doctorPassed, runDoctor } from 'src/core/doctor'
import { StoreIndexReader } from 'src/core/doctor/storeReader'
import { ensureFresh } from 'src/core/freshness'
import { defaultRegistry } from 'src/languages'
import { createTempIndex, type TempIndex } from '../helpers/tempIndex'
import { git } from '../helpers/tempWorkspace'

let t: TempIndex | undefined
afterEach(async () => {
  await t?.cleanup()
  t = undefined
})

const paths = () => t!.ctx.store.listFiles().map((file) => file.path)
const symbolNames = (path: string) =>
  t!.ctx.store.symbolsInFile(path).map((s) => s.name)

/** Pretends a live, ready watcher leader exists (this process), so repo scope uses dirty marks. */
function becomeLiveLeader(index: TempIndex): void {
  index.ctx.store.tryAcquireLeader(process.pid, Date.now(), 60_000, () => true)
  index.ctx.store.setLeaderReady(process.pid, true)
}

describe('ensureFresh: repo scope without a watcher', () => {
  test('reconciles additions, changes, deletions and renames with no server running', async () => {
    t = await createTempIndex(
      {
        'a.ts': 'function a() {}\n',
        'b.ts': 'function b() {}\n',
        'c.ts': 'function c() {}\n',
      },
      { git: true },
    )
    const first = await ensureFresh(t.ctx, 'repo')
    expect(first.mode).toBe('full')
    expect(first.indexed.sort()).toEqual(['a.ts', 'b.ts', 'c.ts'])

    await t.write('a.ts', 'function a2() {}\n')
    await t.write('d.ts', 'function d() {}\n')
    await t.remove('b.ts')
    await rename(join(t.root, 'c.ts'), join(t.root, 'e.ts'))

    const second = await ensureFresh(t.ctx, 'repo')
    expect(second.removed.sort()).toEqual(['b.ts', 'c.ts'])
    expect(second.indexed.sort()).toEqual(['a.ts', 'd.ts', 'e.ts'])
    expect(paths()).toEqual(['a.ts', 'd.ts', 'e.ts'])
    expect(symbolNames('a.ts')).toEqual(['a2'])
    expect(symbolNames('e.ts')).toEqual(['c'])
  })

  test('a git branch switch is reflected on the first call', async () => {
    t = await createTempIndex(
      { 'shared.ts': 'function s() {}\n', 'main_only.ts': 'function m() {}\n' },
      { git: true },
    )
    await git(t.root, 'add', '.')
    await git(
      t.root,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t',
      'commit',
      '-qm',
      'main',
    )
    await git(t.root, 'checkout', '-qb', 'feature')
    await t.remove('main_only.ts')
    await t.write('shared.ts', 'function s2() {}\n')
    await t.write('feature_only.ts', 'function f() {}\n')
    await git(t.root, 'add', '-A')
    await git(
      t.root,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t',
      'commit',
      '-qm',
      'feature',
    )

    await ensureFresh(t.ctx, 'repo')
    expect(paths()).toEqual(['feature_only.ts', 'shared.ts'])
    await git(t.root, 'checkout', '-q', '-')
    await ensureFresh(t.ctx, 'repo')
    expect(paths()).toEqual(['main_only.ts', 'shared.ts'])
    expect(symbolNames('shared.ts')).toEqual(['s'])
  })

  test('a second pass with nothing changed indexes nothing', async () => {
    t = await createTempIndex({ 'a.ts': 'function a() {}\n' })
    await ensureFresh(t.ctx, 'repo')
    const again = await ensureFresh(t.ctx, 'repo')
    expect(again.indexed).toEqual([])
    expect(again.removed).toEqual([])
  })

  test('newly ignored files are removed, newly unignored files added', async () => {
    t = await createTempIndex(
      { 'a.ts': 'function a() {}\n', 'gen/g.ts': 'function g() {}\n' },
      { git: true },
    )
    await ensureFresh(t.ctx, 'repo')
    await t.write('.gitignore', 'gen/\n')
    const report = await ensureFresh(t.ctx, 'repo')
    expect(report.removed).toEqual(['gen/g.ts'])
    expect(paths()).toEqual(['.gitignore', 'a.ts'])
  })

  test('a budget stops early, reports pending files and marks them dirty for the next pass', async () => {
    t = await createTempIndex({
      'a.ts': 'function a() {}\n',
      'b.ts': 'function b() {}\n',
    })
    const report = await ensureFresh(t.ctx, 'repo', { budgetMs: -1 })
    expect(report.indexed).toEqual([])
    expect(report.pending.sort()).toEqual(['a.ts', 'b.ts'])
    expect(
      t.ctx.store
        .listDirty()
        .map((m) => m.path)
        .sort(),
    ).toEqual(['a.ts', 'b.ts'])
    const next = await ensureFresh(t.ctx, 'repo')
    expect(next.indexed.sort()).toEqual(['a.ts', 'b.ts'])
    expect(t.ctx.store.listDirty()).toEqual([])
  })
})

describe('ensureFresh: file scope', () => {
  test('re-checks only the named files', async () => {
    t = await createTempIndex({
      'a.ts': 'function a() {}\n',
      'b.ts': 'function b() {}\n',
    })
    await ensureFresh(t.ctx, 'repo')
    await t.write('a.ts', 'function a2() {}\n')
    await t.write('b.ts', 'function b2() {}\n')
    const report = await ensureFresh(t.ctx, { paths: ['a.ts'] })
    expect(report).toMatchObject({ mode: 'files', indexed: ['a.ts'] })
    expect(symbolNames('a.ts')).toEqual(['a2'])
    expect(symbolNames('b.ts')).toEqual(['b'])
  })

  test('adds a new file unless the inventory would ignore it', async () => {
    t = await createTempIndex(
      { '.gitignore': 'secret.ts\n', 'a.ts': 'function a() {}\n' },
      { git: true },
    )
    await t.write('new.ts', 'function n() {}\n')
    await t.write('secret.ts', 'function s() {}\n')
    const report = await ensureFresh(t.ctx, {
      paths: ['new.ts', 'secret.ts', 'missing.ts'],
    })
    expect(report.indexed).toEqual(['new.ts'])
    expect(t.ctx.store.getFile('secret.ts')).toBeNull()
  })
})

describe('ensureFresh: repo scope with a live watcher', () => {
  test('processes only dirty marks, including files and deleted directories', async () => {
    t = await createTempIndex({
      'a.ts': 'function a() {}\n',
      'dir/x.ts': 'function x() {}\n',
      'dir/y.ts': 'function y() {}\n',
      'untouched.ts': 'function u() {}\n',
    })
    await ensureFresh(t.ctx, 'repo')
    becomeLiveLeader(t)

    await t.write('a.ts', 'function a2() {}\n')
    await t.write('new.ts', 'function n() {}\n')
    await rm(join(t.root, 'dir'), { recursive: true })
    // Changed on disk but never marked: a live watcher would have marked it, so dirty mode trusts its absence.
    await t.write('untouched.ts', 'function u2() {}\n')
    t.ctx.store.markDirty(['a.ts', 'new.ts', 'dir'])

    const report = await ensureFresh(t.ctx, 'repo', { trustWatcher: true })
    expect(report.mode).toBe('dirty')
    expect(report.indexed.sort()).toEqual(['a.ts', 'new.ts'])
    expect(report.removed.sort()).toEqual(['dir/x.ts', 'dir/y.ts'])
    expect(symbolNames('untouched.ts')).toEqual(['u'])
    expect(t.ctx.store.listDirty()).toEqual([])
  })

  test('a changed .gitignore forces a full reconcile', async () => {
    t = await createTempIndex({
      'a.ts': 'function a() {}\n',
      'gen/g.ts': 'function g() {}\n',
    })
    await ensureFresh(t.ctx, 'repo')
    becomeLiveLeader(t)
    await t.write('.gitignore', 'gen/\n')
    t.ctx.store.markDirty(['.gitignore'])
    const report = await ensureFresh(t.ctx, 'repo', { trustWatcher: true })
    expect(report.mode).toBe('full')
    expect(report.removed).toEqual(['gen/g.ts'])
    expect(t.ctx.store.listDirty()).toEqual([])
  })

  test('a dead leader means full reconciles again', async () => {
    t = await createTempIndex({ 'a.ts': 'function a() {}\n' })
    t.ctx.store.tryAcquireLeader(999_999_999, Date.now(), 60_000, () => true)
    t.ctx.store.setLeaderReady(999_999_999, true)
    expect(
      (await ensureFresh(t.ctx, 'repo', { trustWatcher: true })).mode,
    ).toBe('full')
  })

  test('without trustWatcher (every tool call), an edit the watcher has not marked yet is still seen', async () => {
    t = await createTempIndex({ 'a.ts': 'function a() {}\n' })
    await ensureFresh(t.ctx, 'repo')
    becomeLiveLeader(t)
    await t.write('b.ts', 'function b() {}\n')
    const report = await ensureFresh(t.ctx, 'repo')
    expect(report.mode).toBe('full')
    expect(report.added).toEqual(['b.ts'])
  })
})

describe('doctor on the v2 store', () => {
  test('a freshly reconciled index passes every target', async () => {
    t = await createTempIndex(
      {
        'api.ts': 'export function load() {}\n',
        'app.ts': "import { load } from './api'\nload()\n",
        'README.md': '# readme\n',
      },
      { extractor: defaultRegistry() },
    )
    await ensureFresh(t.ctx, 'repo')
    const report = await runDoctor(t, new StoreIndexReader(t.ctx))
    expect(report.targets.filter((target) => !target.pass)).toEqual([])
    expect(doctorPassed(report)).toBe(true)
  })

  test('a stale index is caught before refresh and fixed by it', async () => {
    t = await createTempIndex({ 'a.ts': 'export function a() {}\n' })
    await ensureFresh(t.ctx, 'repo')
    await mkdir(join(t.root, 'sub'))
    await t.write('sub/b.ts', 'export function b() {}\n')
    await t.write('a.ts', '\nexport function a() {}\n')
    await t.age('a.ts')

    const stale = await runDoctor(t, new StoreIndexReader(t.ctx))
    expect(doctorPassed(stale)).toBe(false)
    await ensureFresh(t.ctx, 'repo')
    expect(doctorPassed(await runDoctor(t, new StoreIndexReader(t.ctx)))).toBe(
      true,
    )
  })
})
