import type { ChangeEdge, ChangeGraph } from './changeGraph'

export type ReadingDirection = 'dependencies-first' | 'entry-first'

/** One numbered step: a file, or files that depend on each other (read together), with the changed tests attached to them. */
export type ReadingStep = {
  order: number
  /** Connected group the step belongs to (0 = largest). */
  group: number
  files: string[]
  tests: string[]
}

export type ReadingOrder = {
  steps: ReadingStep[]
  /** Changed files with no link to another changed file. */
  other: string[]
  /** Deleted files. */
  removed: string[]
  /** Changed test → the file in `steps` it is listed with. */
  testOf: Map<string, string>
}

/**
 * Orders the changed files so that each comes before the files that use it (or after, with
 * `entry-first`). Files that depend on each other form one step. Ties go to the file more
 * changed files depend on, then more changed declarations, then hand-written before
 * generated, then path. Connected groups come largest first; unlinked files go to `other`.
 * A changed test is listed with the file it depends on most instead of being numbered.
 */
export function readingOrder(
  graph: ChangeGraph,
  direction: ReadingDirection = 'dependencies-first',
): ReadingOrder {
  const live = graph.files.filter((f) => f.status !== 'deleted')
  const removed = graph.files
    .filter((f) => f.status === 'deleted')
    .map((f) => f.path)
  const liveSet = new Set(live.map((f) => f.path))
  const edges = graph.edges.filter(
    (e) => e.from !== e.to && liveSet.has(e.from) && liveSet.has(e.to),
  )
  const hosts = attachTests(graph, edges)
  const nodes = live.map((f) => f.path).filter((path) => !hosts.has(path))
  const inner = edges.filter((e) => !hosts.has(e.from) && !hosts.has(e.to))
  const testsOf = invert(hosts)
  const rank = rankOf(graph, inner)

  const steps: ReadingStep[] = []
  const other: string[] = []
  const groups = connectedGroups(nodes, inner).sort(
    (a, b) => b.length - a.length || a[0]!.localeCompare(b[0]!),
  )
  for (const group of groups) {
    const [only] = group
    if (group.length === 1 && !testsOf.has(only!)) {
      other.push(only!)
      continue
    }
    const members = new Set(group)
    const ordered = orderGroup(
      group,
      inner.filter((e) => members.has(e.from)),
      rank,
    )
    if (direction === 'entry-first') ordered.reverse()
    const groupIndex = new Set(steps.map((s) => s.group)).size
    for (const files of ordered)
      steps.push({
        order: steps.length + 1,
        group: groupIndex,
        files,
        tests: files.flatMap((f) => testsOf.get(f) ?? []).sort(),
      })
  }
  return { steps, other: other.sort(), removed: removed.sort(), testOf: hosts }
}

/** Changed test file → the non-test file it depends on most (symbol edges first, then more symbols, then path). */
function attachTests(
  graph: ChangeGraph,
  edges: ChangeEdge[],
): Map<string, string> {
  const isTest = new Set(graph.files.filter((f) => f.test).map((f) => f.path))
  const hosts = new Map<string, string>()
  for (const test of isTest) {
    const [best] = edges
      .filter((e) => e.from === test && !isTest.has(e.to))
      .sort((a, b) => strength(b) - strength(a) || a.to.localeCompare(b.to))
    if (best) hosts.set(test, best.to)
  }
  return hosts
}

/** Symbol edges outweigh import edges; more shared symbols outweigh fewer. */
function strength(edge: ChangeEdge): number {
  return edge.kind === 'symbol' ? 1 + edge.symbols.length : 0
}

function invert(hosts: Map<string, string>): Map<string, string[]> {
  const tests = new Map<string, string[]>()
  for (const [test, host] of hosts)
    tests.set(host, [...(tests.get(host) ?? []), test])
  return tests
}

/** Sort key for a step: more dependents, more changed declarations, hand-written, then path. */
type Rank = (files: string[]) => [number, number, number, string]

function rankOf(graph: ChangeGraph, edges: ChangeEdge[]): Rank {
  const byPath = new Map(graph.files.map((f) => [f.path, f]))
  return (files) => {
    const members = new Set(files)
    const dependents = new Set(
      edges
        .filter((e) => members.has(e.to) && !members.has(e.from))
        .map((e) => e.from),
    )
    const symbols = files.reduce(
      (n, f) => n + (byPath.get(f)?.symbols.length ?? 0),
      0,
    )
    const generated = files.every((f) => byPath.get(f)?.generated) ? 1 : 0
    return [-dependents.size, -symbols, generated, files[0]!]
  }
}

function compareRank(
  a: [number, number, number, string],
  b: [number, number, number, string],
): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3].localeCompare(b[3])
}

/** Weakly connected groups of `nodes`, each sorted by path. */
function connectedGroups(nodes: string[], edges: ChangeEdge[]): string[][] {
  const neighbours = adjacency(nodes, edges, true)
  const seen = new Set<string>()
  const groups: string[][] = []
  for (const start of [...nodes].sort()) {
    if (seen.has(start)) continue
    const group: string[] = []
    const stack = [start]
    seen.add(start)
    while (stack.length) {
      const node = stack.pop()!
      group.push(node)
      for (const next of neighbours.get(node) ?? [])
        if (!seen.has(next)) {
          seen.add(next)
          stack.push(next)
        }
    }
    groups.push(group.sort())
  }
  return groups
}

function adjacency(
  nodes: string[],
  edges: ChangeEdge[],
  undirected: boolean,
): Map<string, Set<string>> {
  const map = new Map(nodes.map((n) => [n, new Set<string>()]))
  for (const e of edges) {
    map.get(e.from)?.add(e.to)
    if (undirected) map.get(e.to)?.add(e.from)
  }
  return map
}

/**
 * Dependencies-first order of one connected group: its strongly connected components,
 * topologically sorted, choosing the best-ranked ready component at each step.
 */
function orderGroup(
  nodes: string[],
  edges: ChangeEdge[],
  rank: Rank,
): string[][] {
  const components = stronglyConnected(nodes, adjacency(nodes, edges, false))
  const componentOf = new Map<string, number>()
  components.forEach((c, i) => c.forEach((n) => componentOf.set(n, i)))
  const waitingOn = components.map(() => new Set<number>())
  for (const e of edges) {
    const from = componentOf.get(e.from)!
    const to = componentOf.get(e.to)!
    if (from !== to) waitingOn[from]!.add(to)
  }
  const ranks = components.map((c) => rank(c))
  const done = new Set<number>()
  const order: string[][] = []
  while (done.size < components.length) {
    const ready = components
      .map((_, i) => i)
      .filter(
        (i) => !done.has(i) && [...waitingOn[i]!].every((d) => done.has(d)),
      )
      .sort((a, b) => compareRank(ranks[a]!, ranks[b]!))
    const next = ready[0]!
    done.add(next)
    order.push(components[next]!)
  }
  return order
}

/** Tarjan's strongly connected components; each component sorted by path. */
export function stronglyConnected(
  nodes: string[],
  next: Map<string, Set<string>>,
): string[][] {
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const onStack = new Set<string>()
  const stack: string[] = []
  const components: string[][] = []
  const visit = (node: string) => {
    index.set(node, index.size)
    low.set(node, index.get(node)!)
    stack.push(node)
    onStack.add(node)
    for (const to of next.get(node) ?? []) {
      if (!index.has(to)) {
        visit(to)
        low.set(node, Math.min(low.get(node)!, low.get(to)!))
      } else if (onStack.has(to)) {
        low.set(node, Math.min(low.get(node)!, index.get(to)!))
      }
    }
    if (low.get(node) !== index.get(node)) return
    const component: string[] = []
    let member: string
    do {
      member = stack.pop()!
      onStack.delete(member)
      component.push(member)
    } while (member !== node)
    components.push(component.sort())
  }
  for (const node of nodes) if (!index.has(node)) visit(node)
  return components
}
