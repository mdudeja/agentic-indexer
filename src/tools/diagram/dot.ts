import {
  groupsOf,
  nodeIds,
  type Diagram,
  type DiagramEdge,
  type DiagramNode,
  type DiagramStyle,
} from './model'

/**
 * A Graphviz `digraph`, unfenced so it pipes straight into `dot -Tsvg`. Groups become
 * `cluster` subgraphs; a node's or edge's last styled class sets its colours, as later
 * classes win in Mermaid.
 */
export function renderDot(diagram: Diagram): string {
  const ids = nodeIds(diagram)
  const lines = [
    `digraph ${quote(diagram.name)} {`,
    `  rankdir=${diagram.direction};`,
    // The newer ranking copes with many edges between clusters ("trouble in init_rank").
    '  newrank=true;',
    '  node [shape=box, style="rounded,filled", fillcolor="#ffffff", fontname="Helvetica", fontsize=11];',
    '  edge [fontname="Helvetica", fontsize=10, color="#57606a"];',
  ]
  const groups = groupsOf(diagram)
  if (!groups) {
    lines.push(...diagram.nodes.map((n) => `  ${nodeLine(n, ids, diagram)}`))
  } else {
    ;[...groups.entries()].forEach(([group, members], i) => {
      lines.push(
        `  subgraph cluster_${i + 1} {`,
        `    label=${quote(group)}; style="rounded,dashed"; color="#8c959f";`,
        ...members.map((n) => `    ${nodeLine(n, ids, diagram)}`),
        '  }',
      )
    })
  }
  lines.push(...diagram.edges.map((e) => `  ${edgeLine(e, ids, diagram)}`))
  lines.push('}')
  return lines.join('\n')
}

function nodeLine(
  node: DiagramNode,
  ids: Map<string, string>,
  diagram: Diagram,
): string {
  const label = [node.label, ...(node.detail ?? [])].map(escapeDot).join('\\n')
  const style = styleOf(node.classes, diagram)
  const attrs = [`label="${label}"`]
  if (style) {
    if (style.fill) attrs.push(`fillcolor="${style.fill}"`)
    attrs.push(`color="${style.stroke}"`)
    if (style.color) attrs.push(`fontcolor="${style.color}"`)
    if (style.dashed) attrs.push('style="rounded,filled,dashed"')
  }
  return `${ids.get(node.key)} [${attrs.join(', ')}];`
}

function edgeLine(
  edge: DiagramEdge,
  ids: Map<string, string>,
  diagram: Diagram,
): string {
  const attrs: string[] = []
  if (edge.weight === 'strong') attrs.push('penwidth=2')
  if (edge.weight === 'dotted') attrs.push('style=dotted')
  if (edge.label) attrs.push(`label="${escapeDot(edge.label)}"`)
  const style = styleOf(edge.classes ?? [], diagram)
  if (style) {
    attrs.push(`color="${style.stroke}"`)
    if (style.width) attrs.push(`penwidth=${style.width}`)
    if (style.dashed && edge.weight !== 'dotted') attrs.push('style=dashed')
  }
  const suffix = attrs.length ? ` [${attrs.join(', ')}]` : ''
  return `${ids.get(edge.from)} -> ${ids.get(edge.to)}${suffix};`
}

/** The style of the last class that has one. */
function styleOf(classes: string[], diagram: Diagram): DiagramStyle | null {
  for (const name of [...classes].reverse()) {
    const style = diagram.styles[name]
    if (style) return style
  }
  return null
}

function quote(text: string): string {
  return `"${escapeDot(text)}"`
}

/** Escapes text for a double-quoted DOT string. */
export function escapeDot(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')
}
