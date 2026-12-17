import { posix } from 'node:path'
import type { IndexContext } from './context'
import type { Resolver } from './resolve'

/**
 * File-level dependencies from imports that resolve inside the workspace, resolved now (never
 * stored), and the directory grouping used to summarise them.
 */

/** Where an import points: a workspace file, or a package directory (Go, Python namespace packages). */
export type DependencyTarget = { path: string; directory: boolean }

/** Importing file → the workspace files and package directories it imports. Self-imports are dropped. */
export function fileDependencies(
  ctx: IndexContext,
  resolver: Resolver,
): Map<string, Map<string, DependencyTarget>> {
  const edges = new Map<string, Map<string, DependencyTarget>>()
  for (const row of ctx.store.importSources()) {
    const resolved = resolver.resolveImport(row.filePath, row.sourceModule)
    if (resolved.kind !== 'file' && resolved.kind !== 'directory') continue
    if (resolved.path === row.filePath) continue
    const targets =
      edges.get(row.filePath) ?? new Map<string, DependencyTarget>()
    targets.set(resolved.path, {
      path: resolved.path,
      directory: resolved.kind === 'directory',
    })
    edges.set(row.filePath, targets)
  }
  return edges
}

/** The first `depth` directory segments of a path (a package directory is its own group); `.` for top-level files. */
export function directoryGroup(
  path: string,
  depth: number,
  isDirectory: boolean,
): string {
  const dir = isDirectory ? path : posix.dirname(path)
  if (dir === '.') return '.'
  return dir.split('/').slice(0, depth).join('/')
}

// ---------------------------------------------------------------------------------------------
// Grouped dependency graph (for diagrams)
// ---------------------------------------------------------------------------------------------

export type Grain = 'directory' | 'file'

/**
 * `directory`: a directory cut at the requested depth, with everything under it. `files`: the
 * files directly in a directory above the cut (`src/*`). `file`: one file. `outside`: files
 * outside the scope, collapsed to the scope root's level (scope `src/tools` → `src/core`).
 */
export type GroupNodeKind = 'directory' | 'files' | 'file' | 'outside'

export type GroupNode = { key: string; kind: GroupNodeKind; files: string[] }

/**
 * `imports` counts file-to-file imports between the two nodes. `cycle`: the two nodes import
 * each other directly (the same definition as `analyze --mode coupling`).
 */
export type GroupEdge = {
  from: string
  to: string
  imports: number
  cycle: boolean
}

export type GroupGraph = { nodes: GroupNode[]; edges: GroupEdge[] }

export type GroupOptions = {
  /** The scope root a file belongs to (`''` for the whole workspace), or null when outside. */
  scopeOf: (path: string) => string | null
  grain: Grain
  /** Directory levels below the scope root at which directories are cut. */
  depth: number
}

/**
 * Groups file dependencies into nodes and weighted edges for a scope. Every code file in the
 * scope is a member of a node; out-of-scope neighbours appear only when linked. An import of
 * a package directory counts as an import of each file in it. Edges between nodes that
 * import each other are marked as cycles. Nodes come in-scope first, then larger, then more connected.
 */
export function groupGraph(
  fileEdges: Map<string, Map<string, DependencyTarget>>,
  files: string[],
  options: GroupOptions,
): GroupGraph {
  const known = new Set(files)
  const byDir = filesByDirectory(files)
  const inside = insideNodes(files, options)
  const outside = new Map<string, GroupNode>()
  const keyOf = (file: string, otherRoot: string | null): string | null => {
    const own = inside.keyOf.get(file)
    if (own) return own
    if (otherRoot === null) return null
    const key = outsideKey(file, otherRoot)
    const node = outside.get(key) ?? { key, kind: 'outside', files: [] }
    if (!node.files.includes(file)) node.files.push(file)
    outside.set(key, node)
    return key
  }
  const weights = new Map<string, number>()
  for (const [from, targets] of fileEdges) {
    if (!known.has(from)) continue
    for (const target of targets.values()) {
      const tos = target.directory
        ? (byDir.get(target.path) ?? [])
        : known.has(target.path)
          ? [target.path]
          : []
      for (const to of tos) {
        const a = keyOf(from, options.scopeOf(to))
        const b = keyOf(to, options.scopeOf(from))
        if (!a || !b || a === b) continue
        weights.set(`${a}\0${b}`, (weights.get(`${a}\0${b}`) ?? 0) + 1)
      }
    }
  }
  const nodes = [...inside.nodes.values(), ...outside.values()]
  const edges = markMutual(
    [...weights].map(([key, imports]) => {
      const [from, to] = key.split('\0') as [string, string]
      return { from, to, imports, cycle: false }
    }),
  )
  return { nodes: rankNodes(nodes, edges), edges }
}

/** In-scope nodes and each in-scope file's node key. */
function insideNodes(
  files: string[],
  { scopeOf, grain, depth }: GroupOptions,
): { nodes: Map<string, GroupNode>; keyOf: Map<string, string> } {
  const nodes = new Map<string, GroupNode>()
  for (const file of files) {
    const root = scopeOf(file)
    if (root === null) continue
    const [key, kind] =
      grain === 'file' ? [file, 'file' as const] : cutAt(file, root, depth)
    const node = nodes.get(key) ?? { key, kind, files: [] }
    node.files.push(file)
    nodes.set(key, node)
  }
  for (const [key, node] of nodes) {
    if (node.kind !== 'files' || node.files.length !== 1) continue
    nodes.delete(key)
    const file = node.files[0]!
    nodes.set(file, { key: file, kind: 'file', files: [file] })
  }
  const keyOf = new Map<string, string>()
  for (const node of nodes.values())
    for (const file of node.files) keyOf.set(file, node.key)
  return { nodes, keyOf }
}

/** The directory node of a file: its directory cut `depth` levels below the root, or `D/*` above the cut. */
function cutAt(
  file: string,
  root: string,
  depth: number,
): [string, GroupNodeKind] {
  const relative = root ? file.slice(root.length + 1) : file
  const dirs = segments(posix.dirname(relative))
  const join = (parts: string[]) => [root, ...parts].filter(Boolean).join('/')
  if (dirs.length >= depth) return [join(dirs.slice(0, depth)), 'directory']
  const dir = join(dirs)
  return [dir ? `${dir}/*` : '*', 'files']
}

/** An out-of-scope file collapsed to as many directory levels as the scope root has. */
function outsideKey(file: string, scopeRoot: string): string {
  const dirs = segments(posix.dirname(file))
  if (dirs.length === 0) return file
  return dirs.slice(0, Math.max(1, segments(scopeRoot).length)).join('/')
}

function segments(path: string): string[] {
  return path === '.' || path === '' ? [] : path.split('/')
}

function filesByDirectory(files: string[]): Map<string, string[]> {
  const byDir = new Map<string, string[]>()
  for (const file of files) {
    const dir = posix.dirname(file)
    byDir.set(dir, [...(byDir.get(dir) ?? []), file])
  }
  return byDir
}

/** Marks edges whose reverse edge exists (the two nodes import each other); sorted by ends. */
function markMutual(edges: GroupEdge[]): GroupEdge[] {
  const pairs = new Set(edges.map((e) => `${e.from}\0${e.to}`))
  return edges
    .map((e) => ({ ...e, cycle: pairs.has(`${e.to}\0${e.from}`) }))
    .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
}

/** In-scope first, then more files, then more edges, then key. */
function rankNodes(nodes: GroupNode[], edges: GroupEdge[]): GroupNode[] {
  const degree = new Map<string, number>()
  for (const e of edges) {
    degree.set(e.from, (degree.get(e.from) ?? 0) + 1)
    degree.set(e.to, (degree.get(e.to) ?? 0) + 1)
  }
  return [...nodes].sort(
    (a, b) =>
      Number(a.kind === 'outside') - Number(b.kind === 'outside') ||
      b.files.length - a.files.length ||
      (degree.get(b.key) ?? 0) - (degree.get(a.key) ?? 0) ||
      a.key.localeCompare(b.key),
  )
}
