import { renderDot } from './dot'
import { renderMermaid } from './mermaid'
import { capDiagram, pruneEdges, type Diagram, type EdgePruning } from './model'

/**
 * Caps a diagram at `limit` nodes, optionally leaves out its weakest edges, and renders it.
 * The "Not shown" lines follow a Mermaid block, and become `//` comments in DOT so the
 * output still pipes into Graphviz.
 */
export function renderCappedDiagram(
  diagram: Diagram,
  format: 'mermaid' | 'dot',
  limit: number,
  noun: string,
  hint: string,
  pruning?: EdgePruning,
): string {
  const capped = capDiagram(diagram, limit, noun, hint)
  const pruned = pruning
    ? pruneEdges(capped.diagram, pruning)
    : { diagram: capped.diagram, notShown: null }
  const text =
    format === 'dot' ? renderDot(pruned.diagram) : renderMermaid(pruned.diagram)
  const notShown = [capped.notShown, pruned.notShown].filter(
    (line): line is string => line !== null,
  )
  const prefix = format === 'dot' ? '// ' : ''
  return [text, ...notShown.map((line) => `${prefix}${line}`)].join('\n')
}
