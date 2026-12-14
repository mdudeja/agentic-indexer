import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from 'bun:test'
import { join } from 'node:path'
import type { FreshnessReport } from 'src/core/freshness'
import { isWatcherLive } from 'src/watcher/leadership'
import { WorkspaceWatcher, type WatcherRole } from 'src/watcher/Watcher'
import { createTempIndex, type TempIndex } from '../helpers/tempIndex'
import { EventLog, pipeLines } from '../helpers/waiting'

const HEARTBEAT_MS = '50'
let savedHeartbeat: string | undefined
beforeAll(() => {
  savedHeartbeat = process.env.IDXR_WATCHER_HEARTBEAT_MS
  process.env.IDXR_WATCHER_HEARTBEAT_MS = HEARTBEAT_MS
})
afterAll(() => {
  if (savedHeartbeat === undefined) delete process.env.IDXR_WATCHER_HEARTBEAT_MS
  else process.env.IDXR_WATCHER_HEARTBEAT_MS = savedHeartbeat
})

let t: TempIndex | undefined
const watchers: WorkspaceWatcher[] = []
afterEach(async () => {
  for (const watcher of watchers.splice(0)) await watcher.stop()
  await t?.cleanup()
  t = undefined
})

describe('WorkspaceWatcher', () => {
  test('the leader reconciles on start, then indexes changes as they happen', async () => {
    t = await createTempIndex({ 'a.ts': 'function a() {}\n' }, { git: true })
    const ready = new EventLog<FreshnessReport>()
    const fresh = new EventLog<FreshnessReport>()
    watchers.push(
      new WorkspaceWatcher(t.ctx, {
        hooks: { onReady: ready.push, onFresh: fresh.push },
      }),
    )
    expect((await ready.waitFor(() => true)).indexed).toEqual(['a.ts'])
    expect(isWatcherLive(t.ctx.store)).toBe(true)

    await t.write('b.ts', 'function b() {}\n')
    await fresh.waitFor((report) => report.indexed.includes('b.ts'))
    expect(t.ctx.store.symbolsInFile('b.ts').map((s) => s.name)).toEqual(['b'])

    await t.remove('a.ts')
    await fresh.waitFor((report) => report.removed.includes('a.ts'))
    expect(t.ctx.store.getFile('a.ts')).toBeNull()
  })

  test('changes under ignored directories are not marked', async () => {
    t = await createTempIndex(
      { '.gitignore': 'build/\n', 'a.ts': 'function a() {}\n' },
      { git: true },
    )
    const ready = new EventLog<FreshnessReport>()
    const marked = new EventLog<string[]>()
    watchers.push(
      new WorkspaceWatcher(t.ctx, {
        hooks: { onReady: ready.push, onMarked: marked.push },
      }),
    )
    await ready.waitFor(() => true)
    await t.write('build/out.ts', 'function o() {}\n')
    await t.write('c.ts', 'function c() {}\n')
    const batch = await marked.waitFor((paths) => paths.includes('c.ts'))
    expect(marked.all.flat()).not.toContain('build/out.ts')
    expect(batch).not.toContain('build/out.ts')
  })

  test('only one watcher leads; a follower takes over when the leader stops', async () => {
    t = await createTempIndex({ 'a.ts': 'function a() {}\n' })
    const rolesA = new EventLog<WatcherRole>()
    const rolesB = new EventLog<WatcherRole>()
    const a = new WorkspaceWatcher(t.ctx, {
      pid: process.pid,
      hooks: { onRole: rolesA.push },
    })
    const b = new WorkspaceWatcher(t.openAnother(), {
      pid: process.ppid,
      hooks: { onRole: rolesB.push },
    })
    watchers.push(b)
    expect(a.currentRole).toBe('leader')
    expect(b.currentRole).toBe('follower')

    await a.stop()
    await rolesB.waitFor((role) => role === 'leader')
    expect(t.ctx.store.getLeader()?.pid).toBe(process.ppid)
  })
})

describe('watch command across processes', () => {
  test('three processes elect one leader, survive a killed leader, and never hit "database is locked"', async () => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 50; i++) files[`src/f${i}.ts`] = `function f${i}() {}\n`
    t = await createTempIndex(files, { git: true, init: true })
    const entry = join(import.meta.dir, '..', '..', 'index.ts')
    const procs = [0, 1, 2].map(() => {
      const proc = Bun.spawn(['bun', entry, 'watch', '--cwd', t!.root], {
        stdout: 'pipe',
        stderr: 'pipe',
        env: { ...process.env, IDXR_WATCHER_HEARTBEAT_MS: '100' },
      })
      const out = new EventLog<string>()
      const err = new EventLog<string>()
      void pipeLines(proc.stdout, out)
      void pipeLines(proc.stderr, err)
      return { proc, out, err }
    })

    try {
      const roles = await Promise.all(
        procs.map(({ out }) => out.waitFor((line) => line.startsWith('role '))),
      )
      expect(roles.filter((role) => role === 'role leader')).toHaveLength(1)
      const leader = procs[roles.indexOf('role leader')]!
      await leader.out.waitFor((line) => line.startsWith('ready'))

      // Concurrent edits while every process is attached to the store.
      for (let i = 0; i < 50; i++)
        await t.write(`src/f${i}.ts`, `function g${i}() {}\n`)
      await leader.out.waitFor((line) => line.startsWith('fresh'))

      leader.proc.kill('SIGKILL')
      const followers = procs.filter((p) => p !== leader)
      await Promise.race(
        followers.map(({ out }) =>
          out.waitFor((line) => line === 'role leader'),
        ),
      )
      const leaders = followers.filter(({ out }) =>
        out.all.includes('role leader'),
      )
      expect(leaders).toHaveLength(1)
      // Before `ready` the new leader's initial reconcile would pick the file up instead.
      await leaders[0]!.out.waitFor((line) => line.startsWith('ready'))

      await t.write('src/late.ts', 'function late() {}\n')
      await leaders[0]!.out.waitFor((line) => /^fresh indexed=[1-9]/.test(line))
      expect(t.ctx.store.getFile('src/late.ts')).not.toBeNull()

      const stderr = procs.flatMap(({ err }) => err.all).join('\n')
      expect(stderr).not.toContain('database is locked')
    } finally {
      for (const { proc } of procs) proc.kill('SIGTERM')
      await Promise.all(procs.map(({ proc }) => proc.exited))
    }
  }, 20_000)
})
