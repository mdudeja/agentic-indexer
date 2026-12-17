import { describe, expect, test } from 'bun:test'
import { escapeDot, renderDot } from 'src/tools/diagram/dot'
import { escapeMermaid, renderMermaid } from 'src/tools/diagram/mermaid'
import { capDiagram, pruneEdges, type Diagram } from 'src/tools/diagram/model'
import { withFooter } from 'src/tools/tool'

const SMALL: Diagram = {
  name: 'deps',
  direction: 'LR',
  nodes: [
    { key: 'a', label: 'src/a.ts', detail: ['2 files'], classes: ['dir'] },
    { key: 'b', label: 'src/"b" <x>', classes: ['dir', 'gen'] },
    { key: 'c', label: 'c', classes: [] },
  ],
  edges: [
    { from: 'a', to: 'b', weight: 'strong', label: '3' },
    { from: 'b', to: 'a', weight: 'weak', classes: ['cycle'] },
    { from: 'c', to: 'a', weight: 'dotted', classes: ['cycle'] },
  ],
  styles: {
    dir: { fill: '#fff', stroke: '#000', color: '#111' },
    gen: { fill: '#eee', stroke: '#888', dashed: true },
    cycle: { stroke: '#f00', width: 2 },
  },
}

/** Twenty nodes in two groups, enough to group. */
function large(): Diagram {
  const nodes = Array.from({ length: 20 }, (_, i) => ({
    key: `k${i}`,
    label: `node ${i}`,
    classes: [],
    group: i < 10 ? 'src/' : 'tests/',
  }))
  return { ...SMALL, nodes, edges: [{ from: 'k0', to: 'k19', weight: 'weak' }] }
}

describe('mermaid', () => {
  test('nodes, edges, classes and link styles', () => {
    expect(renderMermaid(SMALL).split('\n')).toEqual([
      '```mermaid',
      'flowchart LR',
      '  n1["src/a.ts<br/>2 files"]:::dir',
      '  n2["src/#quot;b#quot; #lt;x#gt;"]:::dir',
      '  n3["c"]',
      '  n1 ==>|"3"| n2',
      '  n2 --> n1',
      '  n3 -.-> n1',
      '  classDef dir fill:#fff,stroke:#000,color:#111',
      '  classDef gen fill:#eee,stroke:#888,stroke-dasharray:4 3',
      '  class n2 gen',
      '  linkStyle 1,2 stroke:#f00,stroke-width:2px',
      '```',
    ])
  })

  test('large diagrams are grouped into subgraphs', () => {
    const out = renderMermaid(large())
    expect(out).toContain('  subgraph g1["src/"]\n    n1["node 0"]')
    expect(out).toContain('  subgraph g2["tests/"]')
    expect(out.match(/^ {2}end$/gm)).toHaveLength(2)
  })

  test('escapes quotes, angle brackets and #', () => {
    expect(escapeMermaid('a "b" <c> #d')).toBe(
      'a #quot;b#quot; #lt;c#gt; #35;d',
    )
  })
})

describe('dot', () => {
  test('nodes take their last styled class; edges their weight and class', () => {
    const lines = renderDot(SMALL).split('\n')
    expect(lines[0]).toBe('digraph "deps" {')
    expect(lines.slice(1, 3)).toEqual(['  rankdir=LR;', '  newrank=true;'])
    expect(lines).toContain(
      '  n1 [label="src/a.ts\\n2 files", fillcolor="#fff", color="#000", fontcolor="#111"];',
    )
    expect(lines).toContain(
      '  n2 [label="src/\\"b\\" <x>", fillcolor="#eee", color="#888", style="rounded,filled,dashed"];',
    )
    expect(lines).toContain('  n3 [label="c"];')
    expect(lines).toContain('  n1 -> n2 [penwidth=2, label="3"];')
    expect(lines).toContain('  n2 -> n1 [color="#f00", penwidth=2];')
    expect(lines).toContain(
      '  n3 -> n1 [style=dotted, color="#f00", penwidth=2];',
    )
    expect(lines.at(-1)).toBe('}')
  })

  test('large diagrams are grouped into clusters', () => {
    const out = renderDot(large())
    expect(out).toContain('  subgraph cluster_1 {\n    label="src/";')
    expect(out).toContain('  subgraph cluster_2 {\n    label="tests/";')
  })

  test('escapes backslashes, quotes and newlines', () => {
    expect(escapeDot('a\\b "c"\nd')).toBe('a\\\\b \\"c\\"\\nd')
  })
})

describe('capDiagram', () => {
  test('keeps the first nodes and the edges between them, and names the rest', () => {
    const { diagram, notShown } = capDiagram(SMALL, 2, 'files', 'raise "limit"')
    expect(diagram.nodes.map((n) => n.key)).toEqual(['a', 'b'])
    expect(diagram.edges.map((e) => `${e.from}>${e.to}`)).toEqual([
      'a>b',
      'b>a',
    ])
    expect(notShown).toBe('Not shown: 1 files (c); raise "limit".')
    expect(capDiagram(SMALL, 3, 'files', 'x').notShown).toBeNull()
  })
})

describe('pruneEdges', () => {
  const nodes = ['a', 'b', 'c'].map((key) => ({ key, label: key, classes: [] }))
  const link = (
    from: string,
    to: string,
    strength?: number,
    pinned = false,
  ) => ({ from, to, weight: 'weak' as const, strength, pinned })
  const diagram: Diagram = {
    ...SMALL,
    nodes,
    edges: [
      link('a', 'b', 5),
      link('b', 'c', 3),
      link('c', 'a', 1),
      link('a', 'c', 1),
      link('b', 'a', 1, true),
      link('c', 'b'),
    ],
  }
  const describe = (n: number, k: number) => `${n} below ${k}`

  test('keeps the strongest links within the budget; pinned and unweighted ones stay', () => {
    const { diagram: kept, notShown } = pruneEdges(diagram, {
      perNode: 1,
      describe,
    })
    expect(kept.edges.map((e) => `${e.from}>${e.to}`)).toEqual([
      'a>b',
      'b>c',
      'b>a',
      'c>b',
    ])
    expect(notShown).toBe('2 below 3')
  })

  test('an explicit threshold wins; nothing cut means no line', () => {
    expect(
      pruneEdges(diagram, { perNode: 1, minStrength: 5, describe }).notShown,
    ).toBe('3 below 5')
    expect(pruneEdges(diagram, { perNode: 10, describe }).notShown).toBeNull()
  })
})

describe('withFooter', () => {
  test('keeps machine-readable output valid', () => {
    const footer = ['1 changed files are not indexed yet']
    expect(withFooter({ text: 'answer' }, footer)).toBe(
      'answer\n\n---\n1 changed files are not indexed yet',
    )
    expect(
      JSON.parse(withFooter({ text: '{"a":1}', format: 'json' }, footer)),
    ).toEqual({ a: 1, footer })
    expect(withFooter({ text: 'digraph {}', format: 'dot' }, footer)).toBe(
      'digraph {}\n// 1 changed files are not indexed yet',
    )
    expect(withFooter({ text: 'x', format: 'json' }, [])).toBe('x')
  })
})
