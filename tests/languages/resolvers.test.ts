import { afterEach, describe, expect, test } from 'bun:test'
import { resolveEcmaImport } from 'src/languages/_shared/resolvers/ecma'
import { resolveGoImport } from 'src/languages/_shared/resolvers/go'
import { resolvePythonImport } from 'src/languages/_shared/resolvers/python'
import {
  modulePathOf,
  resolveRustImport,
} from 'src/languages/_shared/resolvers/rust'
import { goImportLocalName } from 'src/languages/go/pack'
import {
  createTempWorkspace,
  type TempWorkspace,
} from '../helpers/tempWorkspace'

let ws: TempWorkspace | undefined
afterEach(async () => {
  await ws?.cleanup()
  ws = undefined
})

describe('ecma resolver', () => {
  test('relative imports, tsconfig paths, index files, assets, packages and builtins', async () => {
    ws = await createTempWorkspace({
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          moduleResolution: 'bundler',
          baseUrl: '.',
          paths: { '@c/*': ['common/*'] },
        },
      }),
      'src/app.ts': '',
      'src/util.ts': '',
      'src/lib/index.ts': '',
      'src/styles.css': '',
      'common/types.ts': '',
      'node_modules/pkg/package.json': JSON.stringify({ main: 'index.js' }),
      'node_modules/pkg/index.js': '',
    })
    const from = { root: ws.root, fromPath: 'src/app.ts' }
    expect(resolveEcmaImport('./util', from)).toEqual({
      kind: 'file',
      path: 'src/util.ts',
    })
    expect(resolveEcmaImport('./lib', from)).toEqual({
      kind: 'file',
      path: 'src/lib/index.ts',
    })
    expect(resolveEcmaImport('@c/types', from)).toEqual({
      kind: 'file',
      path: 'common/types.ts',
    })
    expect(resolveEcmaImport('./styles.css', from)).toEqual({
      kind: 'file',
      path: 'src/styles.css',
    })
    expect(resolveEcmaImport('pkg', from)).toEqual({ kind: 'external' })
    expect(resolveEcmaImport('node:fs', from)).toEqual({ kind: 'external' })
    expect(resolveEcmaImport('fs', from)).toEqual({ kind: 'external' })
    expect(resolveEcmaImport('./missing', from)).toEqual({
      kind: 'unresolved',
    })
  })

  test('follows solution-style tsconfig references to the project that includes the file', async () => {
    ws = await createTempWorkspace({
      'tsconfig.json': JSON.stringify({
        files: [],
        references: [{ path: './tsconfig.app.json' }],
      }),
      'tsconfig.app.json': JSON.stringify({
        compilerOptions: {
          moduleResolution: 'bundler',
          paths: { '@/*': ['./src/*'] },
        },
        include: ['src'],
      }),
      'src/main.ts': '',
      'src/feature.ts': '',
    })
    expect(
      resolveEcmaImport('@/feature', {
        root: ws.root,
        fromPath: 'src/main.ts',
      }),
    ).toEqual({ kind: 'file', path: 'src/feature.ts' })
  })
})

describe('python resolver', () => {
  test('relative and absolute modules, packages, namespace packages and externals', async () => {
    ws = await createTempWorkspace({
      'app/__init__.py': '',
      'app/models.py': '',
      'app/api/views.py': '',
      'app/api/__init__.py': '',
      'app/ns/thing.py': '',
      'src/lib/core.py': '',
    })
    const from = { root: ws.root, fromPath: 'app/api/views.py' }
    expect(resolvePythonImport('.', from)).toEqual({
      kind: 'file',
      path: 'app/api/__init__.py',
    })
    expect(resolvePythonImport('..models', from)).toEqual({
      kind: 'file',
      path: 'app/models.py',
    })
    expect(resolvePythonImport('app.models', from)).toEqual({
      kind: 'file',
      path: 'app/models.py',
    })
    expect(resolvePythonImport('app.ns', from)).toEqual({
      kind: 'directory',
      path: 'app/ns',
    })
    expect(resolvePythonImport('lib.core', from)).toEqual({
      kind: 'file',
      path: 'src/lib/core.py',
    })
    expect(resolvePythonImport('requests', from)).toEqual({ kind: 'external' })
    expect(resolvePythonImport('..missing', from)).toEqual({
      kind: 'unresolved',
    })
  })
})

describe('go resolver', () => {
  test('maps module-relative import paths to package directories', async () => {
    ws = await createTempWorkspace({
      'svc/go.mod': 'module example.com/app\n\ngo 1.22\n',
      'svc/cmd/main.go': '',
      'svc/internal/store/db.go': '',
    })
    const from = { root: ws.root, fromPath: 'svc/cmd/main.go' }
    expect(resolveGoImport('example.com/app/internal/store', from)).toEqual({
      kind: 'directory',
      path: 'svc/internal/store',
    })
    expect(resolveGoImport('example.com/app/internal/gone', from)).toEqual({
      kind: 'unresolved',
    })
    expect(resolveGoImport('fmt', from)).toEqual({ kind: 'external' })
    expect(resolveGoImport('github.com/x/y', from)).toEqual({
      kind: 'external',
    })
  })

  test('local names follow the last path segment, skipping major versions', () => {
    expect(goImportLocalName('github.com/go-chi/chi/v5')).toBe('chi')
    expect(goImportLocalName('gopkg.in/yaml.v3')).toBe('yaml')
    expect(goImportLocalName('net/http')).toBe('http')
  })
})

describe('rust resolver', () => {
  test('crate, self, super and crate-root paths resolve to module files', async () => {
    ws = await createTempWorkspace({
      'app/Cargo.toml': '[package]\nname = "app"\n',
      'app/src/lib.rs': '',
      'app/src/config.rs': '',
      'app/src/db/mod.rs': '',
      'app/src/db/pool.rs': '',
      'app/src/db/pool/conn.rs': '',
    })
    const fromPool = { root: ws.root, fromPath: 'app/src/db/pool.rs' }
    expect(resolveRustImport('crate::config', fromPool)).toEqual({
      kind: 'file',
      path: 'app/src/config.rs',
    })
    expect(resolveRustImport('crate::config::Settings', fromPool)).toEqual({
      kind: 'file',
      path: 'app/src/config.rs',
    })
    expect(resolveRustImport('super::pool', fromPool)).toEqual({
      kind: 'file',
      path: 'app/src/db/pool.rs',
    })
    expect(resolveRustImport('self::conn', fromPool)).toEqual({
      kind: 'file',
      path: 'app/src/db/pool/conn.rs',
    })
    expect(resolveRustImport('crate::db', fromPool)).toEqual({
      kind: 'file',
      path: 'app/src/db/mod.rs',
    })
    expect(
      resolveRustImport('config::Settings', {
        root: ws.root,
        fromPath: 'app/src/lib.rs',
      }),
    ).toEqual({ kind: 'file', path: 'app/src/config.rs' })
    expect(resolveRustImport('std::collections', fromPool)).toEqual({
      kind: 'external',
    })
  })

  test('module paths of files', () => {
    expect(modulePathOf('lib.rs')).toEqual([])
    expect(modulePathOf('main.rs')).toEqual([])
    expect(modulePathOf('db/mod.rs')).toEqual(['db'])
    expect(modulePathOf('db/pool.rs')).toEqual(['db', 'pool'])
  })
})
