import { afterEach, describe, expect, test } from 'bun:test'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { changedFiles, parseNameStatus, readBlobs } from 'src/core/git'
import {
  commitAll,
  createTempWorkspace,
  git,
  type TempWorkspace,
} from '../helpers/tempWorkspace'

let ws: TempWorkspace | undefined
afterEach(async () => {
  await ws?.cleanup()
  ws = undefined
})

const BASE = {
  '.gitignore': 'build/\n',
  'src/keep.ts': 'export const keep = 1\n',
  'src/edit.ts': 'export const edit = 1\n',
  'src/gone.ts': 'export const gone = 1\n',
  'src/moved.ts': 'export const moved = "a file long enough to be a rename"\n',
  'src/shadow.ts': 'export const shadow = 1\n',
  'src/untracked-edit.ts': 'export const before = 1\n',
}

async function committed(): Promise<TempWorkspace> {
  const workspace = await createTempWorkspace(BASE, { git: true })
  await commitAll(workspace.root, 'base')
  return workspace
}

describe('changedFiles', () => {
  test('modified, added, deleted and renamed files; ignored and unchanged untracked files are left out', async () => {
    ws = await committed()
    await ws.write('src/edit.ts', 'export const edit = 2\n')
    await ws.write('src/new.ts', 'export const fresh = 1\n')
    await ws.write('build/out.js', 'ignored\n')
    await rm(join(ws.root, 'src/gone.ts'))
    await git(ws.root, 'mv', 'src/moved.ts', 'src/renamed.ts')
    // Untracked again, but identical to the committed blob: not a change.
    await git(ws.root, 'rm', '--cached', '-q', 'src/shadow.ts')
    // Untracked again and edited: modified.
    await git(ws.root, 'rm', '--cached', '-q', 'src/untracked-edit.ts')
    await ws.write('src/untracked-edit.ts', 'export const after = 1\n')

    const result = await changedFiles(ws.root, 'HEAD')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.files).toEqual([
      { path: 'src/edit.ts', status: 'modified' },
      { path: 'src/gone.ts', status: 'deleted' },
      { path: 'src/new.ts', status: 'added' },
      { path: 'src/renamed.ts', oldPath: 'src/moved.ts', status: 'renamed' },
      { path: 'src/untracked-edit.ts', status: 'modified' },
    ])
  })

  test('a file moved without git is paired with the deleted original', async () => {
    ws = await committed()
    await rm(join(ws.root, 'src/moved.ts'))
    await ws.write('lib/moved.ts', BASE['src/moved.ts'])
    const result = await changedFiles(ws.root, 'HEAD')
    expect(result.ok && result.files).toEqual([
      { path: 'lib/moved.ts', oldPath: 'src/moved.ts', status: 'renamed' },
    ])
  })

  test('paths are relative to a workspace inside the repository', async () => {
    ws = await committed()
    await ws.write('src/edit.ts', 'export const edit = 3\n')
    await ws.write('src/extra.ts', 'x\n')
    await ws.write('outside.ts', 'x\n')
    const result = await changedFiles(join(ws.root, 'src'), 'HEAD')
    expect(result.ok && result.files).toEqual([
      { path: 'edit.ts', status: 'modified' },
      { path: 'extra.ts', status: 'added' },
    ])
  })

  test('an unknown revision, a repository without commits, and no repository give a reason', async () => {
    ws = await committed()
    const bad = await changedFiles(ws.root, 'no-such-branch')
    expect(bad).toEqual({
      ok: false,
      reason: '"no-such-branch" is not a commit in this repository.',
    })
    const empty = await createTempWorkspace({ 'a.ts': '' }, { git: true })
    const plain = await createTempWorkspace({ 'a.ts': '' })
    try {
      expect(await changedFiles(empty.root, 'HEAD')).toEqual({
        ok: false,
        reason: '"HEAD" is not a commit in this repository (no commits yet?).',
      })
      expect(await changedFiles(plain.root, 'HEAD')).toEqual({
        ok: false,
        reason: 'this workspace is not a git repository.',
      })
    } finally {
      await empty.cleanup()
      await plain.cleanup()
    }
  })
})

describe('readBlobs', () => {
  test('reads old contents in one call; missing paths are left out', async () => {
    ws = await committed()
    await ws.write('src/edit.ts', 'changed\n')
    const blobs = await readBlobs(ws.root, 'HEAD', [
      'src/edit.ts',
      'src/missing.ts',
      'src/keep.ts',
    ])
    const text = (path: string) => new TextDecoder().decode(blobs.get(path))
    expect([...blobs.keys()].sort()).toEqual(['src/edit.ts', 'src/keep.ts'])
    expect(text('src/edit.ts')).toBe(BASE['src/edit.ts'])
    expect(text('src/keep.ts')).toBe(BASE['src/keep.ts'])
  })
})

describe('parseNameStatus', () => {
  test('reads statuses, renames and copies', () => {
    expect(
      parseNameStatus(
        [
          'M',
          'a',
          'A',
          'b',
          'D',
          'c',
          'R087',
          'd',
          'e',
          'C100',
          'f',
          'g',
          'T',
          'h',
          '',
        ].join('\0'),
      ),
    ).toEqual([
      { path: 'a', status: 'modified' },
      { path: 'b', status: 'added' },
      { path: 'c', status: 'deleted' },
      { path: 'e', oldPath: 'd', status: 'renamed' },
      { path: 'g', status: 'added' },
      { path: 'h', status: 'modified' },
    ])
  })
})
