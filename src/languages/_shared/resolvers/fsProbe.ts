import { statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { toPosix } from 'src/utils/paths'
import type { ResolvedImport } from '../../types'

/** Returns 'file', 'dir' or null for a workspace-relative path. */
export function pathKind(root: string, relPath: string): 'file' | 'dir' | null {
  try {
    const stats = statSync(join(root, relPath))
    if (stats.isFile()) return 'file'
    if (stats.isDirectory()) return 'dir'
    return null
  } catch {
    return null
  }
}

/** The first candidate that exists as a file, as a resolved import. */
export function firstFile(
  root: string,
  candidates: string[],
): ResolvedImport | null {
  for (const candidate of candidates) {
    if (pathKind(root, candidate) === 'file')
      return { kind: 'file', path: normalise(root, candidate) }
  }
  return null
}

/** Normalises `a/./b/../c` to a clean workspace-relative path. */
export function normalise(root: string, relPath: string): string {
  return toPosix(relative(root, join(root, relPath)))
}
