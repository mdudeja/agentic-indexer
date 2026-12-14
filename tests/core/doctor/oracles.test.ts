import { describe, expect, test } from 'bun:test'
import {
  findDeclarations,
  isFirstClassPath,
  moduleNamesOf,
  moduleReferences,
  referencedModules,
  samePackage,
} from 'src/core/doctor/oracles'
import {
  bareMentions,
  containsWord,
  mentionedNames,
  qualifiedMentions,
} from 'src/core/doctor/textScan'

const names = (path: string, source: string) =>
  findDeclarations(path, source).map(
    (d) => `${d.line}:${d.name}:${d.exported ? 'E' : '-'}`,
  )

describe('doctor oracles', () => {
  test('TypeScript/JS top-level declarations', () => {
    const source = [
      'import { x } from "y"',
      'export const a = 1',
      'export default function Main() {}',
      'export async function load() {}',
      'export const enum Mode { A }',
      'export abstract class Base {}',
      'export interface Props {}',
      'export type Id = string',
      'export type { Other } from "./other"',
      'export declare const injected: number',
      'function helper() {}',
      'const local = 2',
      '  const nested = 3',
      'export default () => null',
    ].join('\n')
    expect(names('a.tsx', source)).toEqual([
      '2:a:E',
      '3:Main:E',
      '4:load:E',
      '5:Mode:E',
      '6:Base:E',
      '7:Props:E',
      '8:Id:E',
      '10:injected:E',
      '11:helper:-',
      '12:local:-',
    ])
  })

  test('Python: underscore names are private, constants count', () => {
    const source =
      'class Api:\n    def method(self): pass\ndef run(): pass\nasync def fetch(): pass\ndef _private(): pass\nMAX_SIZE = 10\nx == 1\n'
    expect(names('m.py', source)).toEqual([
      '1:Api:E',
      '3:run:E',
      '4:fetch:E',
      '5:_private:-',
      '6:MAX_SIZE:E',
    ])
  })

  test('methods are marked as members (Go receivers, indented Rust functions)', () => {
    const members = (path: string, text: string) =>
      findDeclarations(path, text)
        .filter((d) => d.member)
        .map((d) => d.name)
    expect(
      members('x.go', 'func Run() {}\nfunc (s *Server) Start() {}\n'),
    ).toEqual(['Start'])
    expect(
      members(
        'lib.rs',
        'pub fn run() {}\nimpl S {\n    pub fn go(&self) {}\n}\n',
      ),
    ).toEqual(['go'])
  })

  test('Go: capitalised names are exported, methods included', () => {
    const source =
      'package x\nfunc Run() {}\nfunc (s *Server) Start() {}\nfunc helper() {}\ntype Config struct{}\nvar debug = false\n'
    expect(names('x.go', source)).toEqual([
      '2:Run:E',
      '3:Start:E',
      '4:helper:-',
      '5:Config:E',
      '6:debug:-',
    ])
  })

  test('Go: names in top-level const/var/type groups, not groups inside functions', () => {
    const source = [
      'package x',
      'const (',
      '\tactionRoleEnded audit.Action = "role.ended"',
      '\tMaxConns, minConns = 10, 1',
      '',
      '\t// a comment',
      '\t_ = 0',
      ')',
      'var (',
      '\tErrClosed = errors.New("closed")',
      ')',
      'func f() {',
      '\tvar (',
      '\t\tlocal = 1',
      '\t)',
      '}',
    ].join('\n')
    expect(names('x.go', source)).toEqual([
      '3:actionRoleEnded:-',
      '4:MaxConns:E',
      '4:minConns:-',
      '10:ErrClosed:E',
      '12:f:-',
    ])
  })

  test('Rust: pub marks exports, including pub(crate) and const fn', () => {
    const source =
      'pub fn run() {}\nfn helper() {}\npub(crate) struct S;\npub const fn make() {}\npub const MAX: u8 = 1;\nimpl S {\n    pub async fn go(&self) {}\n}\nmod tests;\n'
    expect(names('lib.rs', source)).toEqual([
      '1:run:E',
      '2:helper:-',
      '3:S:E',
      '4:make:E',
      '5:MAX:E',
      '7:go:E',
      '9:tests:-',
    ])
  })

  test('non-first-class files have no oracle', () => {
    expect(isFirstClassPath('README.md')).toBe(false)
    expect(isFirstClassPath('Makefile')).toBe(false)
    expect(isFirstClassPath('src/App.TSX')).toBe(true)
    expect(findDeclarations('a.md', 'export const a = 1')).toEqual([])
  })
})

describe('text scan', () => {
  test('containsWord matches whole identifiers only', () => {
    expect(containsWord('const userId = id', 'id')).toBe(true)
    expect(containsWord('const userId = 1', 'id')).toBe(false)
    expect(containsWord('$store.get()', '$store')).toBe(true)
  })

  test('bare and qualified mentions are told apart', () => {
    const names = new Set(['New', 'Open'])
    const text = 'q := generated.New(db)\nOpen()\n'
    expect(bareMentions(text, names)).toEqual(new Set(['Open']))
    expect(qualifiedMentions(text, names)).toEqual(new Set(['generated.New']))
  })

  test('mentionedNames returns the subset of names present', () => {
    expect(mentionedNames('a(b); c.d', new Set(['b', 'd', 'e']))).toEqual(
      new Set(['b', 'd']),
    )
  })
})

describe('module references', () => {
  const refs = (path: string, text: string) =>
    [...new Set(moduleReferences(path, text).map((r) => r.name))].sort()

  test('JS/TS: import, export-from, require and dynamic import paths (last segment, no extension)', () => {
    const text = [
      "import { a } from './lib/math'",
      "import b from '@/components/ui/button.tsx'",
      "export * from '../shared'",
      "const c = require('node:fs')",
      "const d = await import('./lazy.js')",
      "import './polyfill'",
      "const s = 'not/an/import'",
    ].join('\n')
    expect(refs('a.ts', text)).toEqual([
      'button',
      'lazy',
      'math',
      'node:fs',
      'polyfill',
      'shared',
    ])
  })

  test('Python: modules and imported names (which may be submodules)', () => {
    const text =
      'import os.path, json as j\nfrom .models import User, Group as G\nfrom pkg import (sub)\n'
    expect(refs('a.py', text)).toEqual([
      'Group',
      'User',
      'json',
      'models',
      'path',
      'pkg',
      'sub',
    ])
  })

  test('Go: import blocks and single imports give package directory names', () => {
    const text =
      'package x\n\nimport (\n\t"fmt"\n\tdb "example.com/app/internal/store"\n)\n\nimport "net/http"\n'
    expect(refs('a.go', text)).toEqual(['fmt', 'http', 'store'])
  })

  test('Rust: module segments of use paths and mod names', () => {
    expect(
      refs('a.rs', 'use crate::config::{Settings, db::*};\nmod routes;\n'),
    ).toEqual(['config', 'crate', 'routes'])
  })

  test('a module is referred to by its stem or its directory; generic stems only by directory', () => {
    expect(moduleNamesOf('src/lib/math.ts')).toEqual(['math', 'lib'])
    expect(moduleNamesOf('src/lib/index.ts')).toEqual(['lib'])
    expect(moduleNamesOf('app/models/__init__.py')).toEqual(['models'])
    expect(samePackage('pkg/a.go', 'pkg/b.go')).toBe(true)
    expect(samePackage('pkg/a.ts', 'pkg/b.ts')).toBe(false)
  })

  test('Go import paths must match the last two directories; aliases are kept', () => {
    const go = moduleReferences(
      'x/a.go',
      'import (\n\tdb "example.com/app/internal/access/generated"\n\t"example.com/app/internal/reports/generated"\n)\n',
    )
    expect(go.map((r) => r.alias)).toEqual(['db', 'generated'])
    const target = 'internal/access/generated/models.go'
    expect(referencedModules('x/a.go', go, target).map((r) => r.alias)).toEqual(
      ['db'],
    )
    expect(referencedModules('x/a.go', go.slice(1), target)).toEqual([])
  })

  test('named imports and namespace bindings are recorded per module', () => {
    const js = moduleReferences(
      'a.ts',
      "import Def, { a, b as c, type T } from './m'\nimport * as ns from './n'\nexport { x } from './o'\nconst { r } = require('./p')\n",
    )
    expect(js.map((r) => [r.name, r.alias, r.names])).toEqual([
      ['m', null, ['a', 'b', 'T']],
      ['n', 'ns', []],
      ['o', null, ['x']],
      ['p', null, ['r']],
    ])
    const py = moduleReferences(
      'a.py',
      'from pkg.models import User as U\nimport pkg.db as database\n',
    )
    expect(py.map((r) => [r.name, r.alias, r.names])).toEqual([
      ['models', null, ['User']],
      ['User', 'User', []],
      ['db', 'database', []],
    ])
    const rs = moduleReferences(
      'a.rs',
      'use crate::config::{Settings, Db as D};\nuse crate::util::parse;\n',
    )
    expect(rs.filter((r) => r.name === 'config').map((r) => r.names)).toEqual([
      ['Settings', 'Db'],
    ])
    expect(rs.filter((r) => r.name === 'util').map((r) => r.names)).toEqual([
      ['parse'],
    ])
  })
})
