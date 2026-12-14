import { describe, expect, test } from 'bun:test'
import { findDeclarations, isFirstClassPath } from 'src/core/doctor/oracles'
import { containsWord, mentionedNames } from 'src/core/doctor/textScan'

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

  test('mentionedNames returns the subset of names present', () => {
    expect(mentionedNames('a(b); c.d', new Set(['b', 'd', 'e']))).toEqual(
      new Set(['b', 'd']),
    )
  })
})
