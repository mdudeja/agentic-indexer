import { posix } from 'node:path'
import type { ResolvedImport, ResolveImportContext } from '../../types'
import { firstFile, pathKind } from './fsProbe'

type CrateFile = {
  /** Workspace-relative `src` directory of the crate. */
  srcDir: string
  /** Module path of the importing file within the crate (`[]` for lib.rs/main.rs). */
  modulePath: string[]
}

/**
 * Resolves Rust `use` paths and `mod` declarations to files of the same crate.
 *
 * - `crate::a::b`, `self::x`, `super::y` are resolved against the module tree (`a.rs`,
 *   `a/mod.rs`). Trailing segments that are items, not modules, are dropped:
 *   `crate::a::Foo` resolves to the file of module `a`.
 * - A first segment naming a module of the crate root (2018-edition paths) is resolved too.
 * - Everything else (`std`, dependencies) is external.
 */
export function resolveRustImport(
  specifier: string,
  ctx: ResolveImportContext,
): ResolvedImport {
  const crate = crateFile(ctx.root, ctx.fromPath)
  if (!crate) return { kind: 'external' }
  const segments = specifier.split('::').filter(Boolean)
  const absolute =
    absoluteModulePath(segments, crate) ??
    crateRootModulePath(ctx.root, crate, segments)
  if (!absolute) return { kind: 'external' }
  for (let length = absolute.length; length >= 0; length--) {
    const file = moduleFile(ctx.root, crate.srcDir, absolute.slice(0, length))
    if (file) return file
  }
  return { kind: 'unresolved' }
}

/** Turns `crate::`, `self::`, `super::` (or a crate-root module name) into a module path from the crate root. */
function absoluteModulePath(
  segments: string[],
  crate: CrateFile,
): string[] | null {
  const [first, ...rest] = segments
  if (first === 'crate') return rest
  if (first === 'self') return [...crate.modulePath, ...rest]
  if (first === 'super') {
    let base = crate.modulePath.slice(0, -1)
    let remaining = rest
    while (remaining[0] === 'super') {
      base = base.slice(0, -1)
      remaining = remaining.slice(1)
    }
    return [...base, ...remaining]
  }
  return null
}

/** 2018-edition path starting with a module of the crate root (`use config::Settings`). */
function crateRootModulePath(
  root: string,
  crate: CrateFile,
  segments: string[],
): string[] | null {
  const [first] = segments
  if (!first || !moduleFile(root, crate.srcDir, [first])) return null
  return segments
}

/** The file of a module path: `src/a/b.rs` or `src/a/b/mod.rs`; the crate root for `[]`. */
function moduleFile(
  root: string,
  srcDir: string,
  modulePath: string[],
): ResolvedImport | null {
  if (modulePath.length === 0)
    return firstFile(root, [
      posix.join(srcDir, 'lib.rs'),
      posix.join(srcDir, 'main.rs'),
    ])
  const base = posix.join(srcDir, ...modulePath)
  return firstFile(root, [`${base}.rs`, posix.join(base, 'mod.rs')])
}

/** Finds the crate (`Cargo.toml` + `src/`) of a file and the file's module path. */
function crateFile(root: string, fromPath: string): CrateFile | null {
  let dir = posix.dirname(fromPath)
  for (;;) {
    const crateDir = dir === '.' ? '' : dir
    if (pathKind(root, posix.join(crateDir, 'Cargo.toml')) === 'file') {
      const srcDir = posix.join(crateDir, 'src')
      if (!fromPath.startsWith(`${srcDir}/`)) return null
      return {
        srcDir,
        modulePath: modulePathOf(fromPath.slice(srcDir.length + 1)),
      }
    }
    if (dir === '.' || dir === '') return null
    dir = posix.dirname(dir)
  }
}

/** `a/b.rs` → `[a, b]`, `a/mod.rs` → `[a]`, `lib.rs`/`main.rs` → `[]`. */
export function modulePathOf(pathInSrc: string): string[] {
  const parts = pathInSrc.replace(/\.rs$/, '').split('/')
  const last = parts.at(-1)
  if (last === 'mod') return parts.slice(0, -1)
  if (parts.length === 1 && (last === 'lib' || last === 'main')) return []
  return parts
}
