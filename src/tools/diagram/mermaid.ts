import {
  groupsOf,
  nodeIds,
  type Diagram,
  type DiagramEdge,
  type DiagramNode,
  type DiagramStyle,
  type EdgeWeight,
} from './model'

const ARROW: Record<EdgeWeight, string> = {
  strong: '==>',
  weak: '-->',
  dotted: '-.->',
}

/**
 * A fenced ```` ```mermaid ```` `flowchart`. Node classes become `classDef` + `:::class` (the
 * main class) and `class` lines (the others); edge classes become `linkStyle` lines.
 */
export function renderMermaid(diagram: Diagram): string {
  const ids = nodeIds(diagram)
  const edgeClasses = new Set(diagram.edges.flatMap((e) => e.classes ?? []))
  const lines = ['```mermaid', `flowchart ${diagram.direction}`]
  lines.push(...nodeLines(diagram, ids))
  lines.push(...diagram.edges.map((e) => `  ${edgeLine(e, ids)}`))
  for (const [name, style] of Object.entries(diagram.styles)) {
    if (!edgeClasses.has(name))
      lines.push(`  classDef ${name} ${styleText(style)}`)
  }
  lines.push(...secondaryClassLines(diagram, ids))
  lines.push(...linkStyleLines(diagram))
  lines.push('```')
  return lines.join('\n')
}

function nodeLines(diagram: Diagram, ids: Map<string, string>): string[] {
  const line = (node: DiagramNode, indent: string) => {
    const main = node.classes[0] ? `:::${node.classes[0]}` : ''
    return `${indent}${ids.get(node.key)}["${nodeLabel(node)}"]${main}`
  }
  const groups = groupsOf(diagram)
  if (!groups) return diagram.nodes.map((n) => line(n, '  '))
  return [...groups.entries()].flatMap(([group, members], i) => [
    `  subgraph g${i + 1}["${escapeMermaid(group)}"]`,
    ...members.map((n) => line(n, '    ')),
    '  end',
  ])
}

function nodeLabel(node: DiagramNode): string {
  return [node.label, ...(node.detail ?? [])].map(escapeMermaid).join('<br/>')
}

function edgeLine(edge: DiagramEdge, ids: Map<string, string>): string {
  const label = edge.label ? `|"${escapeMermaid(edge.label)}"|` : ''
  return `${ids.get(edge.from)} ${ARROW[edge.weight]}${label} ${ids.get(edge.to)}`
}

/** `class n1,n4 generated` for classes after a node's first. */
function secondaryClassLines(
  diagram: Diagram,
  ids: Map<string, string>,
): string[] {
  return Object.keys(diagram.styles).flatMap((name) => {
    const members = diagram.nodes
      .filter((n) => n.classes.indexOf(name) > 0)
      .map((n) => ids.get(n.key)!)
    return members.length ? [`  class ${members.join(',')} ${name}`] : []
  })
}

/** `linkStyle 2,5 stroke:…` per edge class, by edge index. */
function linkStyleLines(diagram: Diagram): string[] {
  return Object.entries(diagram.styles).flatMap(([name, style]) => {
    const indices = diagram.edges.flatMap((e, i) =>
      e.classes?.includes(name) ? [i] : [],
    )
    return indices.length
      ? [`  linkStyle ${indices.join(',')} ${styleText(style)}`]
      : []
  })
}

function styleText(style: DiagramStyle): string {
  return [
    style.fill && `fill:${style.fill}`,
    `stroke:${style.stroke}`,
    style.color && `color:${style.color}`,
    style.width && `stroke-width:${style.width}px`,
    style.dashed && 'stroke-dasharray:4 3',
  ]
    .filter(Boolean)
    .join(',')
}

/** Escapes text for a quoted Mermaid label (entity codes for `#`, quotes and angle brackets). */
export function escapeMermaid(text: string): string {
  return text
    .replace(/#/g, '#35;')
    .replace(/"/g, '#quot;')
    .replace(/</g, '#lt;')
    .replace(/>/g, '#gt;')
}
