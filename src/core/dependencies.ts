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
