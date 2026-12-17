import { posix } from 'node:path'
import type { IndexContext } from 'src/core/context'
import { isTestPath } from 'src/core/pathClasses'
import type { Resolver, Usages } from 'src/core/resolve'
import type { SymbolRow } from 'src/store/schema'
import type { FileChange } from './fileChanges'

/**
 * `from` depends on `to`. A symbol edge means `from` uses (through an import, or in the same
 * package) declarations that changed in `to`, listed in `symbols`. An import edge means only
 * that `from` imports `to`.
 */
export type ChangeEdge = {
  from: string
  to: string
  kind: 'symbol' | 'import'
  symbols: string[]
}

export type ChangeGraph = { files: FileChange[]; edges: ChangeEdge[] }

/** Links between the changed files that still exist, resolved from the current index. */
export async function buildChangeGraph(
  ctx: IndexContext,
  resolver: Resolver,
  files: FileChange[],
): Promise<ChangeGraph> {
  const live = new Set(
    files.filter((f) => f.status !== 'deleted').map((f) => f.path),
  )
  const symbolEdges = await symbolEdgesBetween(ctx, resolver, files, live)
  const importEdges = importEdgesBetween(ctx, resolver, live).filter(
    (edge) =>
      !symbolEdges.some((s) => s.from === edge.from && s.to === edge.to),
  )
  return { files, edges: [...symbolEdges, ...importEdges] }
}

/** Edges from changed files that use a declaration added or changed in another changed file. */
async function symbolEdgesBetween(
  ctx: IndexContext,
  resolver: Resolver,
  files: FileChange[],
  live: Set<string>,
): Promise<ChangeEdge[]> {
  const edges = new Map<string, ChangeEdge>()
  const usages = memoUsages(resolver)
  for (const file of files) {
    if (!live.has(file.path)) continue
    for (const change of file.symbols) {
      if (change.change === 'removed') continue
      const users = await changedUsersOf(ctx, usages, file.path, change, live)
      for (const user of users) {
        const key = `${user}\0${file.path}`
        const edge = edges.get(key) ?? {
          from: user,
          to: file.path,
          kind: 'symbol' as const,
          symbols: [],
        }
        if (!edge.symbols.includes(change.qualifiedName))
          edge.symbols.push(change.qualifiedName)
        edges.set(key, edge)
      }
    }
  }
  return [...edges.values()]
}

/**
 * Other changed files that use the declaration through a link the resolver establishes
 * (`imported` or `same-package`). A member is reached through its top-level owner, in files
 * that also mention the member's name; name-only matches never count.
 */
async function changedUsersOf(
  ctx: IndexContext,
  usagesOf: (symbol: SymbolRow) => Promise<Usages>,
  path: string,
  change: { qualifiedName: string; name: string; kind: string },
  live: Set<string>,
): Promise<string[]> {
  const symbol = ctx.store
    .symbolsByQualifiedName(change.qualifiedName, path)
    .find((s) => s.kind === change.kind)
  if (!symbol) return []
  const owner = topLevelOwner(ctx, symbol)
  const { usages } = await usagesOf(owner)
  const users = new Set(
    usages
      .filter((u) => u.class === 'imported' || u.class === 'same-package')
      .map((u) => u.ref.filePath)
      .filter((user) => user !== path && live.has(user)),
  )
  if (owner === symbol) return [...users]
  return [...users].filter((user) =>
    ctx.store.refsInFile(user).some((ref) => ref.name === symbol.name),
  )
}

/** `Resolver.usagesOf`, computed once per symbol (members of one owner share its usages). */
function memoUsages(
  resolver: Resolver,
): (symbol: SymbolRow) => Promise<Usages> {
  const memo = new Map<number, Promise<Usages>>()
  return (symbol) => {
    const cached = memo.get(symbol.id)
    if (cached) return cached
    const usages = resolver.usagesOf(symbol)
    memo.set(symbol.id, usages)
    return usages
  }
}

/** The top-level declaration containing a member, in the same file; the symbol itself otherwise. */
function topLevelOwner(ctx: IndexContext, symbol: SymbolRow): SymbolRow {
  let current = symbol
  while (current.parent) {
    const parent = ctx.store
      .symbolsByQualifiedName(current.parent, symbol.filePath)
      .at(0)
    if (!parent) return current
    current = parent
  }
  return current
}

/** Edges from changed files that import another changed file (or its package directory). */
function importEdgesBetween(
  ctx: IndexContext,
  resolver: Resolver,
  live: Set<string>,
): ChangeEdge[] {
  const edges = new Map<string, ChangeEdge>()
  for (const from of live) {
    for (const row of ctx.store.importsInFile(from)) {
      for (const to of importTargets(resolver, from, row.sourceModule, live)) {
        if (to === from) continue
        edges.set(`${from}\0${to}`, { from, to, kind: 'import', symbols: [] })
      }
    }
  }
  return [...edges.values()]
}

function importTargets(
  resolver: Resolver,
  from: string,
  specifier: string,
  live: Set<string>,
): string[] {
  const resolved = resolver.resolveImport(from, specifier)
  if (resolved.kind === 'file')
    return live.has(resolved.path) ? [resolved.path] : []
  if (resolved.kind === 'directory')
    return [...live].filter((path) => posix.dirname(path) === resolved.path)
  return []
}

/** Test files that depend on the changed files (two import levels deep), changed or not, plus changed tests. */
export function testsToRun(
  ctx: IndexContext,
  resolver: Resolver,
  files: FileChange[],
): string[] {
  const tests = new Set<string>()
  for (const file of files) {
    if (file.status === 'deleted') continue
    if (file.test) tests.add(file.path)
    for (const path of resolver.dependentsOf(file.path, 2).keys())
      if (isTestPath(ctx.ws.config, path)) tests.add(path)
  }
  return [...tests].sort()
}
