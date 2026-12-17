import { posix } from 'node:path'
import {
  fileDependencies,
  groupGraph,
  type Grain,
  type GroupEdge,
  type GroupGraph,
  type GroupNode,
} from 'src/core/dependencies'
import {
  directoryRole,
  isEntryPointPath,
  isGeneratedPath,
  isTestPath,
} from 'src/core/pathClasses'
import type { FileRow } from 'src/store/schema'
import type { DiagramEdge, DiagramNode, DiagramStyle } from './diagram/model'
import { renderCappedDiagram } from './diagram/render'
import { filterPaths } from './search'
import type { ToolContext, ToolOutput } from './tool'

/** Scopes with at most this many code files are drawn file by file when `grain` is auto. */
const AUTO_FILE_GRAIN_MAX = 30
const DEFAULT_LIMIT = { mermaid: 40, dot: 500 }
const MORE_HINT = 'narrow "path", lower "depth" or raise "limit"'
/** Without `min_imports`, at most this many links per drawn node (the strongest). */
const LINKS_PER_NODE = 3

export type MapDiagramArgs = {
  path?: string[]
  format: 'mermaid' | 'dot' | 'json'
  grain: 'auto' | Grain
  depth: number
  limit?: number
  min_imports?: number
}

const STYLES: Record<string, DiagramStyle> = {
  directory: { fill: '#ddf4ff', stroke: '#0969da', color: '#1f2328' },
  file: { fill: '#ffffff', stroke: '#57606a', color: '#1f2328' },
  outside: {
    fill: '#f6f8fa',
    stroke: '#8c959f',
    color: '#57606a',
    dashed: true,
  },
  tests: { fill: '#fbefff', stroke: '#8250df', color: '#1f2328' },
  entry: { fill: '#fff8c5', stroke: '#9a6700', color: '#1f2328' },
  generated: { fill: '#f6f8fa', stroke: '#8c959f', color: '#57606a' },
  cycle: { stroke: '#cf222e', width: 2 },
}

/** Facts about one node, shared by the diagram and the JSON. */
type NodeFacts = {
  node: GroupNode
  path: string
  symbols: number
  role: string | null
  entryPoints: string[]
  generated: boolean
  tests: boolean
}

/**
 * How the code in one or more directories depends on itself and its neighbours: directories
 * (or files, for small scopes) linked by resolved imports, with mutual imports marked.
 * Rendered as Mermaid or DOT (the weakest links left out when there are many), or as JSON
 * (everything).
 */
export function mapDiagram(tc: ToolContext, args: MapDiagramArgs): ToolOutput {
  const code = tc.ctx.store.listFiles().filter((f) => f.language)
  const scopeOf = scopeResolver(
    code.map((f) => f.path),
    args.path ?? [],
  )
  const inScope = code.filter((f) => scopeOf(f.path) !== null)
  if (inScope.length === 0)
    return {
      text: `No indexed code files under ${(args.path ?? []).join(', ')}.`,
    }
  const grain =
    args.grain !== 'auto'
      ? args.grain
      : inScope.length <= AUTO_FILE_GRAIN_MAX
        ? 'file'
        : 'directory'
  const fileEdges = fileDependencies(tc.ctx, tc.resolver)
  const graph = groupGraph(
    fileEdges,
    code.map((f) => f.path),
    { scopeOf, grain, depth: args.depth },
  )
  const imported = importedFiles(fileEdges, code)
  const facts = graph.nodes.map((node) => nodeFacts(tc, node, imported))
  const notes = missingImportNotes(tc, code, inScope)
  if (args.format === 'json')
    return {
      text: JSON.stringify(mapJson(args, grain, graph, facts, notes), null, 2),
      format: 'json',
    }
  const diagram = {
    name: 'map',
    direction: 'LR' as const,
    nodes: facts.map(diagramNode),
    edges: diagramEdges(graph.edges),
    styles: STYLES,
  }
  return {
    text: renderCappedDiagram(
      diagram,
      args.format,
      args.limit ?? DEFAULT_LIMIT[args.format],
      grain === 'file' ? 'files' : 'nodes',
      MORE_HINT,
      {
        perNode: LINKS_PER_NODE,
        minStrength: args.min_imports,
        describe: (count, threshold) =>
          `Not shown: ${plural(count, 'weaker link')} (fewer than ${plural(threshold, 'import')}); set "min_imports" to choose.`,
      },
    ),
    notes,
    format: args.format === 'dot' ? 'dot' : undefined,
  }
}

/**
 * `scopeOf` for `groupGraph`: the root of the scope a path falls in (the longest, when
 * several match), `''` without scopes, null outside every scope.
 */
export function scopeResolver(
  paths: string[],
  scopes: string[],
): (path: string) => string | null {
  if (scopes.length === 0) return () => ''
  const rootOf = new Map<string, string>()
  for (const scope of scopes) {
    const root = scopeRoot(scope)
    for (const path of filterPaths(paths, scope)) {
      const own = path === root ? dirOf(path) : root
      const current = rootOf.get(path)
      if (current === undefined || own.length > current.length)
        rootOf.set(path, own)
    }
  }
  return (path) => rootOf.get(path) ?? null
}

/** The directory a scope starts at: a path prefix itself, or a glob's leading directories. */
export function scopeRoot(scope: string): string {
  const trimmed = scope.replace(/\/+$/, '')
  const glob = trimmed.search(/[*?{[]/)
  if (glob < 0) return trimmed
  return dirOf(trimmed.slice(0, glob) + 'x')
}

function dirOf(path: string): string {
  const dir = posix.dirname(path)
  return dir === '.' ? '' : dir
}

/** Files some workspace file imports (directly, or through their package directory). */
function importedFiles(
  fileEdges: ReturnType<typeof fileDependencies>,
  code: FileRow[],
): Set<string> {
  const imported = new Set<string>()
  for (const targets of fileEdges.values())
    for (const target of targets.values()) {
      if (!target.directory) imported.add(target.path)
      else
        code
          .filter((f) => posix.dirname(f.path) === target.path)
          .forEach((f) => imported.add(f.path))
    }
  return imported
}

/** Entry points are files matching `entry_point_patterns` that nothing in the workspace imports (so barrels are not). */
function nodeFacts(
  tc: ToolContext,
  node: GroupNode,
  imported: Set<string>,
): NodeFacts {
  const { config } = tc.ctx.ws
  const symbols = node.files.reduce(
    (n, f) => n + tc.ctx.store.symbolsInFile(f).length,
    0,
  )
  const path =
    node.key === '*'
      ? ''
      : node.key.endsWith('/*')
        ? node.key.slice(0, -2)
        : node.key
  const inside = node.kind !== 'outside'
  return {
    node,
    path,
    symbols,
    role:
      inside && node.kind !== 'file'
        ? directoryRole(config, path, node.files)
        : null,
    entryPoints: inside
      ? node.files.filter(
          (f) => isEntryPointPath(config, f) && !imported.has(f),
        )
      : [],
    generated: node.files.every((f) => isGeneratedPath(config, f)),
    tests: node.files.every((f) => isTestPath(config, f)),
  }
}

function diagramNode(facts: NodeFacts): DiagramNode {
  const { node } = facts
  const label =
    node.key === '*'
      ? '(top-level files)'
      : node.kind === 'directory' ||
          (node.kind === 'outside' && !isFileKey(node))
        ? `${node.key}/`
        : node.key
  const symbols = plural(facts.symbols, 'symbol')
  const size =
    node.kind === 'file'
      ? symbols
      : `${plural(node.files.length, 'file')} · ${symbols}`
  const detail =
    node.kind === 'outside'
      ? ['outside scope']
      : [
          size,
          ...(facts.role ? [`[${facts.role}]`] : []),
          ...(facts.entryPoints.length ? ['entry point'] : []),
        ]
  const main =
    node.kind === 'outside'
      ? 'outside'
      : node.kind === 'file'
        ? 'file'
        : 'directory'
  const extra = [
    ...(facts.tests || facts.role === 'tests' ? ['tests'] : []),
    ...(facts.entryPoints.length ? ['entry'] : []),
    ...(facts.generated ? ['generated'] : []),
  ]
  return {
    key: node.key,
    label,
    detail,
    classes: node.kind === 'outside' ? [main] : [main, ...extra],
    group: groupOf(node, facts.path),
  }
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}

/** An outside node named after a top-level file rather than a directory. */
function isFileKey(node: GroupNode): boolean {
  return node.files.length === 1 && node.files[0] === node.key
}

function groupOf(node: GroupNode, path: string): string {
  if (node.kind === 'outside') return '(outside scope)'
  const parent = node.kind === 'files' ? path : posix.dirname(path)
  return parent === '.' || parent === '' ? '(root)' : `${parent}/`
}

/** Edges labelled with their import count; heavier than the median are strong. Links between nodes that import each other are never left out. */
function diagramEdges(edges: GroupEdge[]): DiagramEdge[] {
  const counts = edges.map((e) => e.imports).sort((a, b) => a - b)
  const median = counts[Math.floor(counts.length / 2)] ?? 0
  return edges.map((e) => ({
    from: e.from,
    to: e.to,
    weight: e.imports >= median ? 'strong' : 'weak',
    label: String(e.imports),
    classes: e.cycle ? ['cycle'] : [],
    strength: e.imports,
    pinned: e.cycle,
  }))
}

/** Languages in scope whose files never record imports (basic language support): they cannot have edges. */
function missingImportNotes(
  tc: ToolContext,
  code: FileRow[],
  inScope: FileRow[],
): string[] {
  const importing = new Set(
    tc.ctx.store.importSources().map((row) => row.filePath),
  )
  const languageImports = new Set(
    code.filter((f) => importing.has(f.path)).map((f) => f.language),
  )
  const counts = new Map<string, number>()
  for (const file of inScope) {
    if (languageImports.has(file.language)) continue
    counts.set(file.language!, (counts.get(file.language!) ?? 0) + 1)
  }
  if (counts.size === 0) return []
  const list = [...counts]
    .map(([language, n]) => plural(n, `${language} file`))
    .join(', ')
  return [
    `No import information for ${list} (basic language support), so they have no edges.`,
  ]
}

function mapJson(
  args: MapDiagramArgs,
  grain: Grain,
  graph: GroupGraph,
  facts: NodeFacts[],
  notes: string[],
) {
  return {
    version: 1,
    scopes: args.path ?? [],
    grain,
    depth: args.depth,
    nodes: facts.map((f) => ({
      id: f.node.key,
      path: f.path,
      kind: f.node.kind,
      files: f.node.files.length,
      symbols: f.symbols,
      role: f.role,
      entryPoints: f.entryPoints,
      generated: f.generated,
    })),
    edges: graph.edges,
    notes,
  }
}
