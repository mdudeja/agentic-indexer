/**
 * A renderer-independent graph for diagrams. Tools build a `Diagram`; `mermaid.ts` and
 * `dot.ts` draw it. Nodes are listed in priority order: `capDiagram` keeps the first ones.
 */

export type DiagramNode = {
  /** Stable identity (usually a path); edges refer to it. Shown in "Not shown" lines. */
  key: string
  label: string
  /** Extra lines under the label. */
  detail?: string[]
  /** Style classes; the first is the node's main class. */
  classes: string[]
  /** Cluster/subgraph label, used when the diagram is large enough to group. */
  group?: string
}

export type EdgeWeight = 'strong' | 'weak' | 'dotted'

export type DiagramEdge = {
  from: string
  to: string
  weight: EdgeWeight
  label?: string
  classes?: string[]
  /** How much the edge matters (e.g. an import count); edges without one are never pruned. */
  strength?: number
  /** Never pruned (e.g. edges that carry a marking). */
  pinned?: boolean
}

export type DiagramStyle = {
  fill?: string
  stroke: string
  color?: string
  dashed?: boolean
  /** Edge classes only. */
  width?: number
}

export type Diagram = {
  /** DOT graph name. */
  name: string
  direction: 'LR' | 'TB'
  nodes: DiagramNode[]
  edges: DiagramEdge[]
  /** Style per class, for nodes and edges, in output order. */
  styles: Record<string, DiagramStyle>
}

/** Above this many nodes, grouped nodes are drawn inside subgraphs/clusters. */
export const GROUP_THRESHOLD = 12

/**
 * Keeps the first `limit` nodes and the edges between them. Returns the trimmed diagram and
 * a `Not shown: …` line (or null) naming what was left out.
 */
export function capDiagram(
  diagram: Diagram,
  limit: number,
  noun: string,
  hint: string,
): { diagram: Diagram; notShown: string | null } {
  if (diagram.nodes.length <= limit) return { diagram, notShown: null }
  const nodes = diagram.nodes.slice(0, limit)
  const kept = new Set(nodes.map((n) => n.key))
  const omitted = diagram.nodes.slice(limit)
  const sample = omitted.slice(0, 5).map((n) => n.key)
  return {
    diagram: {
      ...diagram,
      nodes,
      edges: diagram.edges.filter((e) => kept.has(e.from) && kept.has(e.to)),
    },
    notShown: `Not shown: ${omitted.length} ${noun} (${sample.join(', ')}${omitted.length > 5 ? ', …' : ''}); ${hint}.`,
  }
}

/** Node groups in first-seen order, or null when the diagram is too small to group. */
export function groupsOf(diagram: Diagram): Map<string, DiagramNode[]> | null {
  if (diagram.nodes.length <= GROUP_THRESHOLD) return null
  if (!diagram.nodes.some((n) => n.group)) return null
  const groups = new Map<string, DiagramNode[]>()
  for (const node of diagram.nodes) {
    const group = node.group ?? '(root)'
    groups.set(group, [...(groups.get(group) ?? []), node])
  }
  return groups
}

/** `n1`, `n2`, … in node order. */
export function nodeIds(diagram: Diagram): Map<string, string> {
  return new Map(diagram.nodes.map((n, i) => [n.key, `n${i + 1}`]))
}

/** How `pruneEdges` decides which weak edges to leave out, and how to name them. */
export type EdgePruning = {
  /** Edge budget per drawn node when `minStrength` is not given. */
  perNode: number
  /** Explicit threshold: keep edges at least this strong. */
  minStrength?: number
  /** `Not shown` text for `count` edges weaker than `threshold`. */
  describe: (count: number, threshold: number) => string
}

/**
 * Leaves out the weakest edges: those below `minStrength`, or, without one, below the
 * smallest threshold that keeps the prunable edges within `perNode` × nodes. Pinned edges
 * and edges without a strength always stay.
 */
export function pruneEdges(
  diagram: Diagram,
  pruning: EdgePruning,
): { diagram: Diagram; notShown: string | null } {
  const prunable = diagram.edges.filter(
    (e) => e.strength !== undefined && !e.pinned,
  )
  const budget = Math.ceil(pruning.perNode * diagram.nodes.length)
  const threshold =
    pruning.minStrength ??
    lowestThreshold(
      prunable.map((e) => e.strength!),
      budget,
    )
  const dropped = prunable.filter((e) => e.strength! < threshold)
  if (dropped.length === 0) return { diagram, notShown: null }
  const gone = new Set(dropped)
  return {
    diagram: { ...diagram, edges: diagram.edges.filter((e) => !gone.has(e)) },
    notShown: pruning.describe(dropped.length, threshold),
  }
}

/** The smallest threshold at which at most `budget` strengths reach it (the largest one when none does). */
function lowestThreshold(strengths: number[], budget: number): number {
  const distinct = [...new Set(strengths)].sort((a, b) => a - b)
  for (const threshold of distinct)
    if (strengths.filter((s) => s >= threshold).length <= budget)
      return threshold
  return distinct.at(-1) ?? 0
}
