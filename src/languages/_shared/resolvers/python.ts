import { posix } from 'node:path'
import type { ResolvedImport, ResolveImportContext } from '../../types'
import { firstFile, normalise, pathKind } from './fsProbe'

/** Source roots searched for absolute imports, relative to the workspace. */
const SOURCE_ROOTS = ['', 'src']

/**
 * Resolves Python imports statically, the part of v1's `PythonImportResolver` that needs no
 * interpreter: relative imports (`.mod`, `..pkg.mod`) from the importing file's package, and
 * absolute imports from the workspace root or `src/`. A module is `mod.py`, `mod.pyi` or
 * `mod/__init__.py`; a directory without `__init__.py` is a namespace package. Anything else
 * is treated as an external (installed or standard-library) module.
 */
export function resolvePythonImport(
  specifier: string,
  ctx: ResolveImportContext,
): ResolvedImport {
  const dots = specifier.match(/^\.*/)![0].length
  const segments = specifier.slice(dots).split('.').filter(Boolean)
  const bases = dots > 0 ? [packageDir(ctx.fromPath, dots)] : SOURCE_ROOTS
  for (const base of bases) {
    const resolved = resolveModule(ctx.root, posix.join(base, ...segments))
    if (resolved) return resolved
  }
  return dots > 0 ? { kind: 'unresolved' } : { kind: 'external' }
}

/** `.` is the importing file's package, each extra dot one package up. */
function packageDir(fromPath: string, dots: number): string {
  let dir = posix.dirname(fromPath)
  for (let i = 1; i < dots; i++) dir = posix.dirname(dir)
  return dir === '.' ? '' : dir
}

function resolveModule(
  root: string,
  modulePath: string,
): ResolvedImport | null {
  const asFile = firstFile(root, [
    `${modulePath}.py`,
    `${modulePath}.pyi`,
    posix.join(modulePath, '__init__.py'),
  ])
  if (asFile) return asFile
  if (modulePath && pathKind(root, modulePath) === 'dir')
    return { kind: 'directory', path: normalise(root, modulePath) }
  return null
}
