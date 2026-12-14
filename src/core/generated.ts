import { Glob } from 'bun'
import type { Config } from 'src/config/schema'

const compiled = new WeakMap<Config, Glob[]>()

/**
 * True when a workspace path matches `generated_patterns`. Generated code is indexed and
 * linked like any other; this only decides ranking and labelling at query time, so changing
 * the patterns never requires a rebuild.
 */
export function isGeneratedPath(config: Config, path: string): boolean {
  let globs = compiled.get(config)
  if (!globs) {
    globs = config.generated_patterns.map((pattern) => new Glob(pattern))
    compiled.set(config, globs)
  }
  return globs.some((glob) => glob.match(path))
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
