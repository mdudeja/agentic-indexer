import { afterEach, describe, expect, test } from 'bun:test'
import { symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { classifyFile, isBinary, listWorkspaceFiles } from 'src/core/inventory'
import {
  createTempWorkspace,
  git,
  type TempWorkspace,
} from '../helpers/tempWorkspace'

let ws: TempWorkspace | undefined
afterEach(async () => {
  await ws?.cleanup()
  ws = undefined
})

const paths = async (workspace: TempWorkspace) =>
  (await listWorkspaceFiles(workspace)).map((entry) => entry.path)

const FILES = {
  'src/a.ts': 'export const a = 1\n',
  'src/b.tsx': 'export function B() {}\n',
  'src/gen/out.ts': 'generated\n',
  'build/out.js': 'built\n',
  'node_modules/pkg/index.js': 'dep\n',
  'pkg/.gitignore': 'local.txt\n!keep.txt\n',
  'pkg/local.txt': 'ignored by nested gitignore\n',
  'pkg/keep.txt': 'kept\n',
  'yarn.lock': 'lock\n',
  '.gitignore': 'build/\nsrc/gen/\n',
}

const EXPECTED = [
  '.gitignore',
  'pkg/.gitignore',
  'pkg/keep.txt',
  'src/a.ts',
  'src/b.tsx',
]

describe('listWorkspaceFiles', () => {
  test('in a git repo, lists tracked and untracked files minus gitignore and config ignores', async () => {
    ws = await createTempWorkspace(FILES, { git: true })
    expect(await paths(ws)).toEqual(EXPECTED)
  })

  test('outside git, walks the tree with the same result, including nested .gitignore', async () => {
    ws = await createTempWorkspace(FILES)
    expect(await paths(ws)).toEqual(EXPECTED)
  })

  test('drops tracked files that were deleted from disk', async () => {
    ws = await createTempWorkspace(
      { 'a.ts': 'a\n', 'b.ts': 'b\n' },
      { git: true },
    )
    await git(ws.root, 'add', '.')
    await Bun.file(join(ws.root, 'b.ts')).delete()
    expect(await paths(ws)).toEqual(['a.ts'])
  })

  test('skips symlinks and applies custom ignore patterns', async () => {
    ws = await createTempWorkspace(
      { 'a.ts': 'a\n', 'docs/x.md': '# x\n' },
      { config: { ignore_patterns: ['docs/'] } },
    )
    await symlink(join(ws.root, 'a.ts'), join(ws.root, 'link.ts'))
    expect(await paths(ws)).toEqual(['a.ts'])
  })

  test('reports size and mtime', async () => {
    ws = await createTempWorkspace({ 'a.ts': '12345' })
    const [entry] = await listWorkspaceFiles(ws)
    expect(entry).toMatchObject({ path: 'a.ts', size: 5 })
    expect(entry!.mtimeMs).toBeGreaterThan(0)
  })
})

describe('classifyFile', () => {
  test('classifies text, binary and oversized files', async () => {
    ws = await createTempWorkspace({
      'text.ts': 'const x = 1\n',
      'font.woff2': new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01]),
      'big.ts': 'x'.repeat(100),
    })
    expect(await classifyFile(join(ws.root, 'text.ts'), 12, 50)).toBe('text')
    expect(await classifyFile(join(ws.root, 'font.woff2'), 6, 50)).toBe(
      'binary',
    )
    expect(await classifyFile(join(ws.root, 'big.ts'), 100, 50)).toBe(
      'too_large',
    )
  })

  test('isBinary only looks at the sniff window', () => {
    const late = new Uint8Array(9000).fill(65)
    late[8500] = 0
    expect(isBinary(late)).toBe(false)
    expect(isBinary(new Uint8Array([65, 0, 66]))).toBe(true)
  })
})
