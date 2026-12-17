import { describe, expect, test } from 'bun:test'
import {
  directoryGroup,
  groupGraph,
  type DependencyTarget,
  type GroupOptions,
} from 'src/core/dependencies'

const FILES = [
  'index.ts',
  'src/core/a.ts',
  'src/core/b.ts',
  'src/core/deep/c.ts',
  'src/tools/t1.ts',
  'src/tools/t2.ts',
  'src/tools/diagram/d.ts',
  'src/util.ts',
  'src/helpers.ts',
  'tests/a.test.ts',
  'pkg/one.go',
  'pkg/two.go',
  'cmd/main.go',
]

/** `from > to` pairs; a trailing `/` marks a package-directory target. */
function edges(...pairs: string[]): Map<string, Map<string, DependencyTarget>> {
  const map = new Map<string, Map<string, DependencyTarget>>()
  for (const pair of pairs) {
    const [from, to] = pair.split(' > ') as [string, string]
    const directory = to.endsWith('/')
    const path = directory ? to.slice(0, -1) : to
    const targets = map.get(from) ?? new Map<string, DependencyTarget>()
    targets.set(path, { path, directory })
    map.set(from, targets)
  }
  return map
}

/** Scope by path prefixes; the longest matching root wins. */
function prefixes(...roots: string[]): GroupOptions['scopeOf'] {
  return (path) => {
    if (roots.length === 0) return ''
    const matching = roots.filter((r) => path.startsWith(`${r}/`))
    return matching.sort((a, b) => b.length - a.length)[0] ?? null
  }
}

const EDGES = edges(
  'index.ts > src/tools/t1.ts',
  'src/tools/t1.ts > src/core/a.ts',
  'src/tools/t2.ts > src/core/b.ts',
  'src/tools/t2.ts > src/tools/diagram/d.ts',
  'src/core/a.ts > src/core/deep/c.ts',
  'src/core/a.ts > src/util.ts',
  'src/util.ts > src/core/b.ts',
  'tests/a.test.ts > src/core/a.ts',
  'cmd/main.go > pkg/',
)

const view = (g: ReturnType<typeof groupGraph>) => ({
  nodes: g.nodes.map((n) => `${n.kind}:${n.key}(${n.files.length})`),
  edges: g.edges.map(
    (e) => `${e.from} > ${e.to} ${e.imports}${e.cycle ? ' cycle' : ''}`,
  ),
})

describe('groupGraph', () => {
  test('directories at depth 1 for the whole workspace; package imports count per file', () => {
    const g = groupGraph(EDGES, FILES, {
      scopeOf: prefixes(),
      grain: 'directory',
      depth: 1,
    })
    expect(view(g)).toEqual({
      nodes: [
        'directory:src(8)',
        'directory:pkg(2)',
        'directory:cmd(1)',
        'file:index.ts(1)',
        'directory:tests(1)',
      ],
      edges: ['cmd > pkg 2', 'index.ts > src 1', 'tests > src 1'],
    })
  })

  test('depth counts from the scope root; files above the cut are grouped, or alone when single', () => {
    const g = groupGraph(EDGES, FILES, {
      scopeOf: prefixes('src'),
      grain: 'directory',
      depth: 1,
    })
    expect(view(g)).toEqual({
      nodes: [
        'directory:src/core(3)',
        'directory:src/tools(3)',
        'files:src/*(2)',
        'outside:index.ts(1)',
        'outside:tests(1)',
      ],
      edges: [
        'index.ts > src/tools 1',
        'src/* > src/core 1 cycle',
        'src/core > src/* 1 cycle',
        'src/tools > src/core 2',
        'tests > src/core 1',
      ],
    })
    const deeper = groupGraph(EDGES, FILES, {
      scopeOf: prefixes('src'),
      grain: 'directory',
      depth: 2,
    })
    expect(view(deeper).nodes).toContain('files:src/core/*(2)')
    expect(view(deeper).nodes).toContain('directory:src/core/deep(1)')
    expect(view(deeper).nodes).toContain('directory:src/tools/diagram(1)')
  })

  test('a zoomed scope shows its neighbours outside, in both directions', () => {
    const g = groupGraph(EDGES, FILES, {
      scopeOf: prefixes('src/tools'),
      grain: 'directory',
      depth: 1,
    })
    expect(view(g)).toEqual({
      nodes: [
        'files:src/tools/*(2)',
        'directory:src/tools/diagram(1)',
        'outside:src/core(2)',
        'outside:index.ts(1)',
      ],
      edges: [
        'index.ts > src/tools/* 1',
        'src/tools/* > src/core 2',
        'src/tools/* > src/tools/diagram 1',
      ],
    })
  })

  test('file grain and several scopes', () => {
    const g = groupGraph(EDGES, FILES, {
      scopeOf: prefixes('src/core', 'tests'),
      grain: 'file',
      depth: 2,
    })
    expect(view(g).nodes).toEqual([
      'file:src/core/a.ts(1)',
      'file:src/core/b.ts(1)',
      'file:src/core/deep/c.ts(1)',
      'file:tests/a.test.ts(1)',
      'outside:src/tools(2)',
      'outside:src(1)',
    ])
    expect(view(g).edges).toEqual([
      'src > src/core/b.ts 1',
      'src/core/a.ts > src 1',
      'src/core/a.ts > src/core/deep/c.ts 1',
      'src/tools > src/core/a.ts 1',
      'src/tools > src/core/b.ts 1',
      'tests/a.test.ts > src/core/a.ts 1',
    ])
  })
})

describe('groupGraph cycles', () => {
  test('only nodes that import each other directly form a cycle, as in analyze coupling', () => {
    const files = ['a/x.ts', 'b/x.ts', 'c/x.ts', 'd/x.ts']
    const g = groupGraph(
      edges(
        'a/x.ts > b/x.ts',
        'b/x.ts > c/x.ts',
        'c/x.ts > a/x.ts',
        'c/x.ts > d/x.ts',
        'd/x.ts > c/x.ts',
      ),
      files,
      { scopeOf: prefixes(), grain: 'directory', depth: 1 },
    )
    expect(view(g).edges).toEqual([
      'a > b 1',
      'b > c 1',
      'c > a 1',
      'c > d 1 cycle',
      'd > c 1 cycle',
    ])
  })
})

describe('directoryGroup', () => {
  test('cuts a path to its first directories; packages are their own group', () => {
    expect(directoryGroup('src/core/a.ts', 1, false)).toBe('src')
    expect(directoryGroup('src/core/a.ts', 3, false)).toBe('src/core')
    expect(directoryGroup('index.ts', 2, false)).toBe('.')
    expect(directoryGroup('pkg/sub', 1, true)).toBe('pkg')
  })
})
