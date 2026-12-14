import { readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import type { ResolvedImport, ResolveImportContext } from '../../types'
import { normalise, pathKind } from './fsProbe'

type GoModule = { dir: string; path: string }

const moduleCache = new Map<string, GoModule | null>()

/**
 * Resolves a Go import path to a package directory inside the workspace, using the module
 * path declared in the nearest `go.mod` above the importing file. Paths outside that module
 * (standard library, dependencies) are external.
 */
export function resolveGoImport(
  specifier: string,
  ctx: ResolveImportContext,
): ResolvedImport {
  const mod = nearestModule(ctx.root, posix.dirname(ctx.fromPath))
  if (!mod) return { kind: 'external' }
  if (specifier !== mod.path && !specifier.startsWith(`${mod.path}/`))
    return { kind: 'external' }
  const dir = posix.join(mod.dir, specifier.slice(mod.path.length))
  if (pathKind(ctx.root, dir) !== 'dir') return { kind: 'unresolved' }
  return { kind: 'directory', path: normalise(ctx.root, dir) }
}

/** The `go.mod` in `dir` or the closest directory above it, within the workspace. */
function nearestModule(root: string, dir: string): GoModule | null {
  const key = `${root}\0${dir}`
  const cached = moduleCache.get(key)
  if (cached !== undefined) return cached
  const path = readModulePath(join(root, dir, 'go.mod'))
  const found: GoModule | null = path
    ? { dir: dir === '.' ? '' : dir, path }
    : dir === '.' || dir === ''
      ? null
      : nearestModule(root, posix.dirname(dir))
  moduleCache.set(key, found)
  return found
}

/** The `module` line of a go.mod file, or null. */
export function readModulePath(goModPath: string): string | null {
  try {
    const content = readFileSync(goModPath, 'utf8')
    return /^\s*module\s+("?)([^\s"]+)\1/m.exec(content)?.[2] ?? null
  } catch {
    return null
  }
}

/** Forgets cached go.mod lookups. */
export function resetGoResolver(): void {
  moduleCache.clear()
}
