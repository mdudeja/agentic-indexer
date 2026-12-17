import { describe, expect, test } from 'bun:test'
import type { ChangeEdge, ChangeGraph } from 'src/core/changes/changeGraph'
import type { FileChange } from 'src/core/changes/fileChanges'
import { readingOrder } from 'src/core/changes/readingOrder'
import { diffSymbols, type ComparableSymbol } from 'src/core/changes/symbolDiff'

function sym(
  qualifiedName: string,
  overrides: Partial<ComparableSymbol> = {},
): ComparableSymbol {
  return {
    name: qualifiedName.split('.').at(-1)!,
    qualifiedName,
    kind: 'function',
    signature: `function ${qualifiedName}()`,
    contentHash: `h:${qualifiedName}`,
    nameLine: 1,
    ...overrides,
  }
}

const summary = (changes: ReturnType<typeof diffSymbols>) =>
  changes.map((c) => `${c.change} ${c.qualifiedName}`)

describe('diffSymbols', () => {
  test('added, removed, signature and body changes', () => {
    const before = [
      sym('kept'),
      sym('gone'),
      sym('sig'),
      sym('body', { nameLine: 4 }),
    ]
    const after = [
      sym('kept'),
      sym('sig', { signature: 'function sig(x)', contentHash: 'other' }),
      sym('body', { contentHash: 'changed', nameLine: 4 }),
      sym('fresh', { nameLine: 9 }),
    ]
    expect(summary(diffSymbols(before, after))).toEqual([
      'removed gone',
      'signature sig',
      'body body',
      'added fresh',
    ])
  })

  test('a moved but unchanged declaration is not a change', () => {
    expect(
      diffSymbols([sym('a', { nameLine: 3 })], [sym('a', { nameLine: 30 })]),
    ).toEqual([])
  })

  test('a container that changed only through a member is not reported; the member is', () => {
    const before = [
      sym('Repo', { kind: 'class', signature: 'class Repo' }),
      sym('Repo.save', { kind: 'method' }),
    ]
    const after = [
      sym('Repo', { kind: 'class', signature: 'class Repo', contentHash: 'x' }),
      sym('Repo.save', { kind: 'method', contentHash: 'y' }),
    ]
    expect(summary(diffSymbols(before, after))).toEqual(['body Repo.save'])
  })

  test('a container with a changed signature is reported with its members', () => {
    const before = [sym('Repo', { kind: 'class' }), sym('Repo.save')]
    const after = [
      sym('Repo', { kind: 'class', signature: 'class Repo<T>' }),
      sym('Repo.save', { contentHash: 'y' }),
    ]
    expect(summary(diffSymbols(before, after))).toEqual([
      'signature Repo',
      'body Repo.save',
    ])
  })

  test('members of an added or removed container are folded into it', () => {
    const after = [sym('Repo', { kind: 'class' }), sym('Repo.save')]
    expect(summary(diffSymbols([], after))).toEqual(['added Repo'])
    expect(summary(diffSymbols(after, []))).toEqual(['removed Repo'])
  })

  test('the same name with another kind is a different declaration', () => {
    expect(
      summary(diffSymbols([sym('X', { kind: 'type' })], [sym('X')])),
    ).toEqual(['added X', 'removed X'])
  })
})

function file(path: string, overrides: Partial<FileChange> = {}): FileChange {
  return {
    path,
    status: 'modified',
    symbols: [],
    generated: false,
    test: false,
    ...overrides,
  }
}

function uses(from: string, to: string, symbols = ['s']): ChangeEdge {
  return { from, to, kind: 'symbol', symbols }
}

function imports(from: string, to: string): ChangeEdge {
  return { from, to, kind: 'import', symbols: [] }
}

function graph(files: FileChange[], edges: ChangeEdge[]): ChangeGraph {
  return { files, edges }
}

const stepFiles = (g: ChangeGraph, direction?: 'entry-first') =>
  readingOrder(g, direction).steps.map((s) => s.files.join('+'))

describe('readingOrder', () => {
  test('a chain is read dependencies first, or entry first', () => {
    const g = graph(
      [file('a'), file('b'), file('c')],
      [uses('a', 'b'), uses('b', 'c')],
    )
    expect(stepFiles(g)).toEqual(['c', 'b', 'a'])
    expect(stepFiles(g, 'entry-first')).toEqual(['a', 'b', 'c'])
  })

  test('a diamond puts the shared dependency first and the entry last', () => {
    const g = graph(
      [file('top'), file('left'), file('right'), file('base')],
      [
        uses('top', 'left'),
        uses('top', 'right'),
        uses('left', 'base'),
        uses('right', 'base'),
      ],
    )
    expect(stepFiles(g)).toEqual(['base', 'left', 'right', 'top'])
  })

  test('a cycle is one step', () => {
    const g = graph(
      [file('a'), file('b'), file('c')],
      [uses('a', 'b'), uses('b', 'a'), uses('c', 'a')],
    )
    const order = readingOrder(g)
    expect(order.steps.map((s) => [s.order, s.files])).toEqual([
      [1, ['a', 'b']],
      [2, ['c']],
    ])
  })

  test('groups come largest first; unlinked files go to other, deleted ones to removed', () => {
    const g = graph(
      [
        file('x1'),
        file('x2'),
        file('y1'),
        file('y2'),
        file('y3'),
        file('lonely'),
        file('old', { status: 'deleted' }),
      ],
      [uses('x1', 'x2'), uses('y1', 'y2'), uses('y2', 'y3'), uses('x1', 'old')],
    )
    const order = readingOrder(g)
    expect(order.steps.map((s) => `${s.group}:${s.files[0]}`)).toEqual([
      '0:y3',
      '0:y2',
      '0:y1',
      '1:x2',
      '1:x1',
    ])
    expect(order.other).toEqual(['lonely'])
    expect(order.removed).toEqual(['old'])
  })

  test('ties go to more dependents, then more changed declarations, then hand-written, then path', () => {
    const s = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        qualifiedName: `f${i}`,
        name: `f${i}`,
        kind: 'function',
        change: 'body' as const,
        line: i + 1,
      }))
    const g = graph(
      [
        file('entry'),
        file('popular'),
        file('busy', { symbols: s(3) }),
        file('a-gen', { generated: true }),
        file('b-plain'),
        file('user'),
      ],
      [
        uses('entry', 'popular'),
        uses('entry', 'busy'),
        uses('entry', 'a-gen'),
        uses('entry', 'b-plain'),
        uses('user', 'popular'),
      ],
    )
    expect(stepFiles(g)).toEqual([
      'popular',
      'busy',
      'b-plain',
      'a-gen',
      'entry',
      'user',
    ])
  })

  test('a changed test is listed with the file it depends on most, not numbered', () => {
    const g = graph(
      [
        file('lib'),
        file('helper'),
        file('app'),
        file('lib.test', { test: true }),
      ],
      [
        uses('app', 'lib'),
        imports('lib.test', 'helper'),
        uses('lib.test', 'lib', ['a', 'b']),
        uses('lib.test', 'app', ['c']),
      ],
    )
    const order = readingOrder(g)
    expect(order.steps.map((s) => [s.files, s.tests])).toEqual([
      [['lib'], ['lib.test']],
      [['app'], []],
    ])
    expect(order.other).toEqual(['helper'])
    expect(order.testOf.get('lib.test')).toBe('lib')
  })
})
