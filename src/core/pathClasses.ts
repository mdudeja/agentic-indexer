import { Glob } from 'bun'
import type { Config } from 'src/config/schema'

/**
 * Path classes from config globs: generated code, tests, entry points. They only decide
 * ranking, labelling and which files add-ons skip, never what is indexed, so changing the
 * patterns never requires a rebuild.
 */

const compiled = new WeakMap<readonly string[], Glob[]>()

/** True when `path` matches one of `patterns` (compiled once per pattern list). */
export function matchesAny(patterns: readonly string[], path: string): boolean {
  let globs = compiled.get(patterns)
  if (!globs) {
    globs = patterns.map((pattern) => new Glob(pattern))
    compiled.set(patterns, globs)
  }
  return globs.some((glob) => glob.match(path))
}

/** Generated code (`generated_patterns`): indexed and linked, but ranked last and tagged. */
export function isGeneratedPath(config: Config, path: string): boolean {
  return matchesAny(config.generated_patterns, path)
}

/** Test code (`test_file_patterns`). */
export function isTestPath(config: Config, path: string): boolean {
  return matchesAny(config.test_file_patterns, path)
}

/** Entry points (`entry_point_patterns`). */
export function isEntryPointPath(config: Config, path: string): boolean {
  return matchesAny(config.entry_point_patterns, path)
}

/** Stable sort that moves generated paths after hand-written ones, keeping order otherwise. */
export function handWrittenFirst<T>(
  config: Config,
  items: T[],
  pathOf: (item: T) => string,
): T[] {
  const handWritten = items.filter(
    (item) => !isGeneratedPath(config, pathOf(item)),
  )
  const generated = items.filter((item) =>
    isGeneratedPath(config, pathOf(item)),
  )
  return [...handWritten, ...generated]
}

/** A role guess for a directory from its name (`directory_roles`), or from its files being mostly tests; null when unclear. */
export function directoryRole(
  config: Config,
  dir: string,
  paths: string[],
): string | null {
  const name = dir.split('/').at(-1) ?? ''
  for (const [role, names] of Object.entries(config.directory_roles))
    if (names.includes(name)) return role
  const tests = paths.filter((path) => isTestPath(config, path)).length
  return tests > paths.length / 2 ? 'mostly tests' : null
}
