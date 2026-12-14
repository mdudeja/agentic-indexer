import { afterEach, describe, expect, test } from 'bun:test'
import { ancestorDirs, GitignoreTree } from 'src/core/ignoreRules'
import { ignoredPaths, listWorkspaceFiles } from 'src/core/inventory'
import {
  createTempWorkspace,
  type TempWorkspace,
} from '../helpers/tempWorkspace'

let ws: TempWorkspace | undefined
afterEach(async () => {
  await ws?.cleanup()
  ws = undefined
})

const FILES = {
  '.gitignore': '*.log\nbuild/\n',
  'app.ts': 'a',
  'debug.log': 'l',
  'build/out.js': 'b',
  'pkg/.gitignore': '!keep.log\nlocal/\n',
  'pkg/keep.log': 'k',
  'pkg/other.log': 'o',
  'pkg/local/x.ts': 'x',
  '.agentic/indexer/index.db': 'db',
}

const CANDIDATES = [
  'app.ts',
  'debug.log',
  'build/out.js',
  'pkg/keep.log',
  'pkg/other.log',
  'pkg/local/x.ts',
  '.agentic/indexer/index.db',
  'node_modules/x/index.js',
]

describe('GitignoreTree', () => {
  test('deeper .gitignore files override shallower ones', async () => {
    ws = await createTempWorkspace(FILES)
    const tree = new GitignoreTree(ws)
    const ignored = CANDIDATES.filter((path) => tree.isIgnored(path))
    expect(ignored).toEqual([
      'debug.log',
      'build/out.js',
      'pkg/other.log',
      'pkg/local/x.ts',
      '.agentic/indexer/index.db',
      'node_modules/x/index.js',
    ])
  })

  test('invalidate picks up an edited .gitignore', async () => {
    ws = await createTempWorkspace({ '.gitignore': '', 'a.ts': 'a' })
    const tree = new GitignoreTree(ws)
    expect(tree.isIgnored('a.ts')).toBe(false)
    await ws.write('.gitignore', 'a.ts\n')
    tree.invalidate('')
    expect(tree.isIgnored('a.ts')).toBe(true)
  })

  test('ancestorDirs lists the root and every parent', () => {
    expect(ancestorDirs('a/b/c.ts')).toEqual(['', 'a', 'a/b'])
    expect(ancestorDirs('c.ts')).toEqual([''])
  })
})

describe('ignoredPaths', () => {
  for (const git of [true, false]) {
    test(`agrees with listWorkspaceFiles (${git ? 'git' : 'no git'})`, async () => {
      ws = await createTempWorkspace(FILES, { git })
      const listed = new Set((await listWorkspaceFiles(ws)).map((e) => e.path))
      const ignored = await ignoredPaths(ws, CANDIDATES)
      for (const path of CANDIDATES) {
        if (path.startsWith('node_modules/')) continue
        expect({ path, ignored: ignored.has(path) }).toEqual({
          path,
          ignored: !listed.has(path),
        })
      }
    })
  }

  test('the data directory is always ignored, even with an empty config', async () => {
    ws = await createTempWorkspace(FILES, {
      git: true,
      config: { ignore_patterns: [] },
    })
    const listed = (await listWorkspaceFiles(ws)).map((e) => e.path)
    expect(listed).not.toContain('.agentic/indexer/index.db')
  })
})
