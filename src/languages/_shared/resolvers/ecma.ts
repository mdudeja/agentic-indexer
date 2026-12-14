import { existsSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import ts from 'typescript'
import { isInsideRoot, toPosix } from 'src/utils/paths'
import type { ResolvedImport, ResolveImportContext } from '../../types'

/**
 * Resolves JS/TS import specifiers the way the project's compiler would: the nearest
 * `tsconfig.json`/`jsconfig.json` (following `extends`, `paths` and solution-style
 * `references`) with `ts.resolveModuleName`, then `Bun.resolveSync` for anything TypeScript
 * does not resolve (assets such as `.css`, plain JS projects). Ported from v1's
 * `TypescriptImportResolver` and `BunImportResolver`.
 */
export function resolveEcmaImport(
  specifier: string,
  ctx: ResolveImportContext,
): ResolvedImport {
  if (isBuiltin(specifier)) return { kind: 'external' }
  const fromAbs = join(ctx.root, ctx.fromPath)
  const state = stateFor(ctx.root)
  const config = state.configFor(fromAbs)
  const resolved = ts.resolveModuleName(
    specifier,
    fromAbs,
    config.options,
    ts.sys,
    config.cache,
  ).resolvedModule
  if (resolved) {
    return classify(
      ctx.root,
      resolved.resolvedFileName,
      resolved.isExternalLibraryImport ?? false,
    )
  }
  const viaBun = bunResolve(specifier, dirname(fromAbs))
  if (viaBun) return classify(ctx.root, viaBun, false)
  return isRelative(specifier) ? { kind: 'unresolved' } : { kind: 'external' }
}

const BUILTIN_PREFIXES = ['node:', 'bun:', 'deno:']
const NODE_BUILTINS = new Set(builtinModules)

function isBuiltin(specifier: string): boolean {
  return (
    BUILTIN_PREFIXES.some((prefix) => specifier.startsWith(prefix)) ||
    NODE_BUILTINS.has(specifier)
  )
}

function isRelative(specifier: string): boolean {
  return specifier.startsWith('.') || specifier.startsWith('/')
}

/** Workspace file, or external when it lives in a dependency or outside the workspace. */
function classify(
  root: string,
  absPath: string,
  isExternalLibrary: boolean,
): ResolvedImport {
  if (
    isExternalLibrary ||
    absPath.includes('/node_modules/') ||
    !isInsideRoot(root, absPath)
  ) {
    return { kind: 'external' }
  }
  return { kind: 'file', path: toPosix(relative(root, absPath)) }
}

function bunResolve(specifier: string, fromDir: string): string | null {
  try {
    return Bun.resolveSync(specifier, fromDir)
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------------------------
// Compiler options per directory
// ---------------------------------------------------------------------------------------------

type ConfigEntry = {
  options: ts.CompilerOptions
  cache: ts.ModuleResolutionCache
  /** Absolute paths the config includes (empty when unknown). */
  fileNames: Set<string>
  references: string[]
}

/** Options used when no tsconfig/jsconfig applies: modern bundler resolution. */
const DEFAULT_OPTIONS: ts.CompilerOptions = {
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  module: ts.ModuleKind.ESNext,
  allowJs: true,
  resolveJsonModule: true,
  allowImportingTsExtensions: true,
}

class EcmaResolverState {
  private readonly configs = new Map<string, ConfigEntry>()
  private readonly nearest = new Map<string, string | null>()

  constructor(private readonly root: string) {}

  /** Options for a file: the nearest config, or the referenced project that includes the file. */
  configFor(fromAbs: string): ConfigEntry {
    const path = this.nearestConfig(dirname(fromAbs))
    if (!path) return this.load(null)
    const entry = this.load(path)
    if (entry.fileNames.has(fromAbs) || entry.references.length === 0)
      return entry
    for (const reference of entry.references) {
      const referenced = this.load(reference)
      if (referenced.fileNames.has(fromAbs)) return referenced
    }
    return entry
  }

  private nearestConfig(dir: string): string | null {
    const cached = this.nearest.get(dir)
    if (cached !== undefined) return cached
    let found: string | null = null
    for (const name of ['tsconfig.json', 'jsconfig.json']) {
      const candidate = join(dir, name)
      if (existsSync(candidate)) {
        found = candidate
        break
      }
    }
    if (!found && dir !== this.root && isInsideRoot(this.root, dir)) {
      found = this.nearestConfig(dirname(dir))
    }
    this.nearest.set(dir, found)
    return found
  }

  private load(path: string | null): ConfigEntry {
    const key = path ?? ''
    const cached = this.configs.get(key)
    if (cached) return cached
    const parsed = path ? parseConfig(path) : null
    const options = parsed?.options ?? DEFAULT_OPTIONS
    const entry: ConfigEntry = {
      options,
      cache: ts.createModuleResolutionCache(this.root, (s) => s, options),
      fileNames: new Set(parsed?.fileNames.map((f) => resolve(f)) ?? []),
      references: (parsed?.projectReferences ?? []).map((ref) =>
        ref.path.endsWith('.json') ? ref.path : join(ref.path, 'tsconfig.json'),
      ),
    }
    this.configs.set(key, entry)
    return entry
  }
}

/** Parses a tsconfig with `extends` applied; null when it cannot be read. */
function parseConfig(path: string): ts.ParsedCommandLine | null {
  try {
    return (
      ts.getParsedCommandLineOfConfigFile(
        path,
        {},
        { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
      ) ?? null
    )
  } catch {
    return null
  }
}

const states = new Map<string, EcmaResolverState>()

function stateFor(root: string): EcmaResolverState {
  let state = states.get(root)
  if (!state) {
    state = new EcmaResolverState(root)
    states.set(root, state)
  }
  return state
}

/** Forgets cached compiler options, e.g. after a tsconfig changed. */
export function resetEcmaResolver(root?: string): void {
  if (root) states.delete(root)
  else states.clear()
}
