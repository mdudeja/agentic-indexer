import { readFileSync } from 'node:fs'
import { basename, dirname, join, posix } from 'node:path'
import type { ImportRow, RefRow, SymbolRow } from 'src/store/schema'
import type { IndexContext } from './context'
import type { ResolvedImport } from './extractor'
import { handWrittenFirst } from './pathClasses'

/**
 * Query-time resolution. The store holds per-file facts only; every cross-file link is
 * worked out here, from the current rows, so re-indexing one file can never leave another
 * file's links stale.
 */

/** Readable symbol handle: `path#Qualified.name`. */
export function handleOf(
  symbol: Pick<SymbolRow, 'filePath' | 'qualifiedName'>,
): string {
  return `${symbol.filePath}#${symbol.qualifiedName}`
}

/** How a usage was linked to the symbol, most to least certain. */
export type UsageClass =
  /** In the defining file. */
  | 'same-file'
  /** Through an import binding that resolves to the defining file (re-exports followed). */
  | 'imported'
  /** In another file of the same package (Go), where no import is needed. */
  | 'same-package'
  /** `x.name` where the symbol is a member: matched by member name only. */
  | 'member'
  /** Same name, but no link to the defining file could be established. */
  | 'name-only'

export type Usage = { ref: RefRow; class: UsageClass }

/** A file whose import binding resolves to the symbol (or its file). */
export type ImportSite = { row: ImportRow; viaReexport: boolean }

export type Usages = {
  usages: Usage[]
  importers: ImportSite[]
}

export type CalleeLink =
  | {
      kind: 'local' | 'imported' | 'same-package' | 'member'
      symbol: SymbolRow
    }
  | { kind: 'external' | 'unresolved' }

export type Callee = { ref: RefRow; link: CalleeLink }

export type Caller = {
  ref: RefRow
  caller: SymbolRow | null
  filePath: string
  class: UsageClass
}

const MAX_REEXPORT_DEPTH = 6
const CALL_KINDS = new Set(['call', 'new', 'jsx'])
const NAMESPACE_KINDS = new Set([
  'namespace',
  'glob',
  'dot',
  'module',
  'reexport_namespace',
])

export class Resolver {
  private readonly memo = new Map<string, ResolvedImport>()
  private readonly defaults = new Map<string, SymbolRow | null>()

  constructor(private readonly ctx: IndexContext) {}

  /** Drops memoised import resolutions (after files were added/removed or a config changed). */
  invalidate(): void {
    this.memo.clear()
    this.defaults.clear()
  }

  // -------------------------------------------------------------------------------------------
  // Finding symbols
  // -------------------------------------------------------------------------------------------

  /**
   * Symbols matching a target: `path#Qualified.name`, a qualified name, or a bare name.
   * Exact matches come first, then full-text matches, ranked so exported, type-level and
   * shallow declarations lead, and hand-written code before generated code. Never throws on
   * ambiguity: callers show the candidates.
   */
  findSymbols(target: string, limit = 10): SymbolRow[] {
    const { store } = this.ctx
    const hash = target.indexOf('#')
    if (hash > 0) {
      const path = target.slice(0, hash)
      const qualified = target.slice(hash + 1)
      const exact = store.symbolsByQualifiedName(qualified, path)
      if (exact.length) return exact
      return store
        .symbolsInFile(path)
        .filter(
          (s) =>
            s.name === qualified || s.qualifiedName.endsWith(`.${qualified}`),
        )
    }
    const exact = [
      ...store.symbolsByQualifiedName(target),
      ...(target.includes('.') ? [] : store.symbolsByName(target)),
    ]
    const unique = dedupe(exact)
    const ranked = unique.length
      ? rank(unique)
      : rank(store.searchSymbols(target, limit * 3))
    return handWrittenFirst(
      this.ctx.ws.config,
      ranked,
      (s) => s.filePath,
    ).slice(0, limit)
  }

  // -------------------------------------------------------------------------------------------
  // Imports
  // -------------------------------------------------------------------------------------------

  /** Resolves one import specifier of `fromPath`, memoised per directory. */
  resolveImport(fromPath: string, specifier: string): ResolvedImport {
    const key = `${posix.dirname(fromPath)}\0${specifier}\0${posix.extname(fromPath)}`
    const cached = this.memo.get(key)
    if (cached) return cached
    const resolved =
      this.ctx.extractor.resolveImport?.(
        fromPath,
        specifier,
        this.ctx.ws.root,
      ) ?? ({ kind: 'unresolved' } as const)
    this.memo.set(key, resolved)
    return resolved
  }

  /** True when the import's target is `filePath` (a file), or the package directory containing it. */
  private pointsAt(row: ImportRow, filePath: string): boolean {
    const resolved = this.resolveImport(row.filePath, row.sourceModule)
    if (resolved.kind === 'file') return resolved.path === filePath
    if (resolved.kind === 'directory')
      return resolved.path === posix.dirname(filePath)
    return false
  }

  /**
   * True when importing `name` from the file `row` points at reaches `targetFile`: directly,
   * or through re-exports (`export { name } from`, `export * from`).
   */
  private reachesThroughReexports(
    row: ImportRow,
    name: string,
    targetFile: string,
    depth = 0,
  ): boolean {
    if (depth > MAX_REEXPORT_DEPTH) return false
    const resolved = this.resolveImport(row.filePath, row.sourceModule)
    if (resolved.kind !== 'file') return false
    if (resolved.path === targetFile) return true
    return this.ctx.store.importsInFile(resolved.path).some((next) => {
      if (next.kind === 'reexport' && next.localName === name)
        return this.reachesThroughReexports(
          next,
          next.importedName ?? name,
          targetFile,
          depth + 1,
        )
      if (next.kind === 'reexport_all')
        return this.reachesThroughReexports(next, name, targetFile, depth + 1)
      return false
    })
  }

  /** Import rows (in any file) whose specifier resolves to `filePath`. */
  importersOfFile(filePath: string): ImportRow[] {
    return this.candidateImports(filePath).filter(
      (row) => row.filePath !== filePath && this.pointsAt(row, filePath),
    )
  }

  /**
   * Import rows whose specifier could name `filePath`: one of its path segments equals the
   * file's base name, or its directory's name (for index/mod/__init__ files and packages).
   */
  private candidateImports(filePath: string): ImportRow[] {
    const stem = basename(filePath).replace(/\.[^.]+$/, '')
    const dir = basename(dirname(filePath))
    const names = [...new Set([stem, dir].filter((n) => n && n !== '.'))]
    const rows = names.flatMap((name) =>
      this.ctx.store.importsWithSourceContaining(name),
    )
    const unique = new Map(rows.map((row) => [row.id, row]))
    return [...unique.values()].filter((row) => {
      const segments = row.sourceModule.split(/[/.:\\]+/)
      return names.some((name) => segments.includes(name))
    })
  }

  // -------------------------------------------------------------------------------------------
  // Usages
  // -------------------------------------------------------------------------------------------

  /** Every structured usage of a symbol, classified, plus the import sites that bind it. */
  async usagesOf(symbol: SymbolRow): Promise<Usages> {
    const refs = this.ctx.store.refsByName(symbol.name)
    const classified = new Map<number, Usage>()
    const importers: ImportSite[] = []
    const add = (ref: RefRow, cls: UsageClass) => {
      if (!classified.has(ref.id)) classified.set(ref.id, { ref, class: cls })
    }

    for (const ref of refs) {
      if (ref.filePath === symbol.filePath) add(ref, 'same-file')
    }

    if (!symbol.parent) {
      const isDefault = this.isDefaultExport(symbol)
      for (const site of this.bindingImports(symbol, isDefault)) {
        importers.push(site)
        for (const ref of this.ctx.store.refsByName(site.row.localName)) {
          if (ref.filePath !== site.row.filePath) continue
          if (
            site.row.kind === 'namespace' ||
            site.row.kind === 'reexport_namespace'
          )
            continue
          add(ref, 'imported')
        }
      }
      for (const site of this.namespaceImports(symbol)) {
        let used = false
        for (const ref of refs) {
          if (ref.filePath !== site.row.filePath) continue
          const root = ref.qualifier?.split(/[.:]/)[0]
          const viaNamespace = root === site.row.localName
          const viaGlob =
            ref.qualifier === null && ['glob', 'dot'].includes(site.row.kind)
          if (!viaNamespace && !viaGlob) continue
          add(ref, 'imported')
          used = true
        }
        // A namespace import binds the whole module: it imports this symbol only if used.
        if (used) importers.push(site)
      }
      if (this.ctx.extractor.packageScope?.(symbol.filePath) === 'directory') {
        const dir = posix.dirname(symbol.filePath)
        for (const ref of refs) {
          if (posix.dirname(ref.filePath) === dir && ref.qualifier === null)
            add(ref, 'same-package')
        }
      }
    }

    for (const ref of refs) {
      add(ref, symbol.parent && ref.qualifier !== null ? 'member' : 'name-only')
    }
    const order: UsageClass[] = [
      'same-file',
      'imported',
      'same-package',
      'member',
      'name-only',
    ]
    const usages = [...classified.values()].sort(
      (a, b) =>
        order.indexOf(a.class) - order.indexOf(b.class) ||
        a.ref.filePath.localeCompare(b.ref.filePath) ||
        a.ref.line - b.ref.line,
    )
    return { usages, importers }
  }

  /** Named (or default) import bindings that resolve to the symbol, re-exports followed. */
  private bindingImports(symbol: SymbolRow, isDefault: boolean): ImportSite[] {
    const named = this.ctx.store
      .importsByImportedName(symbol.name)
      .filter((row) => row.kind !== 'reexport_all')
    const defaults = isDefault
      ? this.candidateImports(symbol.filePath).filter(
          (row) => row.kind === 'default',
        )
      : []
    const sites: ImportSite[] = []
    for (const row of [...named, ...defaults]) {
      if (row.filePath === symbol.filePath) continue
      const lookup = row.kind === 'default' ? 'default' : symbol.name
      if (this.pointsAt(row, symbol.filePath)) {
        sites.push({ row, viaReexport: false })
      } else if (
        row.kind !== 'default' &&
        this.reachesThroughReexports(row, lookup, symbol.filePath)
      ) {
        sites.push({ row, viaReexport: true })
      }
    }
    return sites
  }

  /** Namespace-style imports (`import * as ns`, Go/Python modules, globs) of the symbol's file or package. */
  private namespaceImports(symbol: SymbolRow): ImportSite[] {
    return this.candidateImports(symbol.filePath)
      .filter(
        (row) =>
          NAMESPACE_KINDS.has(row.kind) && row.filePath !== symbol.filePath,
      )
      .flatMap((row): ImportSite[] => {
        if (this.pointsAt(row, symbol.filePath))
          return [{ row, viaReexport: false }]
        if (this.reachesThroughReexports(row, symbol.name, symbol.filePath))
          return [{ row, viaReexport: true }]
        return []
      })
  }

  /** True when the symbol is its file's default export (JS/TS). */
  private isDefaultExport(symbol: SymbolRow): boolean {
    return this.defaultExportOf(symbol.filePath)?.id === symbol.id
  }

  /**
   * The file's default export: the top-level declaration written `export default ...`, or the
   * one named in `export default Name`. Reads the file; cached until `invalidate`.
   */
  private defaultExportOf(file: string): SymbolRow | null {
    const cached = this.defaults.get(file)
    if (cached !== undefined) return cached
    const lines = readLines(join(this.ctx.ws.root, file))
    const top = this.ctx.store.symbolsInFile(file).filter((s) => !s.parent)
    const named = lines
      .map(
        (line) =>
          /^\s*export\s+default\s+([A-Za-z_$][\w$]*)\s*;?\s*$/.exec(line)?.[1],
      )
      .find(Boolean)
    const found =
      top.find((s) =>
        /\bexport\s+default\b/.test(lines[s.startLine - 1] ?? ''),
      ) ??
      (named ? top.find((s) => s.name === named) : undefined) ??
      null
    this.defaults.set(file, found)
    return found
  }

  // -------------------------------------------------------------------------------------------
  // Call graph
  // -------------------------------------------------------------------------------------------

  /** Calls (and `new`, JSX) made directly inside a symbol, each linked to its target if possible. */
  callees(symbol: SymbolRow): Callee[] {
    return this.ctx.store
      .refsEnclosedBy(symbol.filePath, symbol.qualifiedName)
      .filter((ref) => CALL_KINDS.has(ref.kind))
      .map((ref) => ({ ref, link: this.linkCall(ref, symbol) }))
  }

  /** Resolves one call site to a declaration: local, imported, same package, own member, or external. */
  private linkCall(ref: RefRow, from: SymbolRow): CalleeLink {
    const { store } = this.ctx
    const imports = store.importsInFile(ref.filePath)
    if (ref.qualifier === null) {
      const local = store
        .symbolsByName(ref.name)
        .filter((s) => s.filePath === ref.filePath && visibleFrom(s, from))
      if (local.length) return { kind: 'local', symbol: closest(local) }
      const binding = imports.find((row) => row.localName === ref.name)
      if (binding)
        return this.linkImported(binding, binding.importedName ?? ref.name)
      if (this.ctx.extractor.packageScope?.(ref.filePath) === 'directory') {
        const dir = posix.dirname(ref.filePath)
        const peer = store
          .symbolsByName(ref.name)
          .find((s) => posix.dirname(s.filePath) === dir && !s.parent)
        if (peer) return { kind: 'same-package', symbol: peer }
      }
      return { kind: 'unresolved' }
    }
    const root = ref.qualifier.split(/[.:(]/)[0] ?? ''
    if (['this', 'self', 'super', 'Self'].includes(root)) {
      const owner = ownerOf(from)
      const member = owner
        ? store.symbolsByQualifiedName(`${owner}.${ref.name}`, ref.filePath)[0]
        : undefined
      return member
        ? { kind: 'member', symbol: member }
        : { kind: 'unresolved' }
    }
    const namespace = imports.find(
      (row) => row.localName === root && NAMESPACE_KINDS.has(row.kind),
    )
    if (namespace) return this.linkImported(namespace, ref.name)
    const binding = imports.find((row) => row.localName === root)
    if (binding) {
      const target = this.linkImported(binding, binding.importedName ?? root)
      if (target.kind !== 'imported') return target
      const member = store.symbolsByQualifiedName(
        `${target.symbol.qualifiedName}.${ref.name}`,
        target.symbol.filePath,
      )[0]
      return member ? { kind: 'member', symbol: member } : target
    }
    return { kind: 'unresolved' }
  }

  /** The declaration an import binding brings in, following re-exports. */
  private linkImported(row: ImportRow, name: string, depth = 0): CalleeLink {
    const resolved = this.resolveImport(row.filePath, row.sourceModule)
    if (resolved.kind === 'external') return { kind: 'external' }
    if (resolved.kind === 'unresolved' || depth > MAX_REEXPORT_DEPTH)
      return { kind: 'unresolved' }
    const files =
      resolved.kind === 'file'
        ? [resolved.path]
        : this.ctx.store
            .filesUnder(resolved.path)
            .filter((p) => posix.dirname(p) === resolved.path)
    for (const file of files) {
      const symbol = this.exportedSymbol(file, name)
      if (symbol) return { kind: 'imported', symbol }
    }
    if (resolved.kind !== 'file') return { kind: 'unresolved' }
    for (const next of this.ctx.store.importsInFile(resolved.path)) {
      if (next.kind === 'reexport' && next.localName === name)
        return this.linkImported(next, next.importedName ?? name, depth + 1)
      if (next.kind === 'reexport_all') {
        const link = this.linkImported(next, name, depth + 1)
        if (link.kind === 'imported') return link
      }
    }
    return { kind: 'unresolved' }
  }

  /** A top-level symbol of `file` named `name` (`default`: the file's default export). */
  private exportedSymbol(file: string, name: string): SymbolRow | null {
    const top = this.ctx.store.symbolsInFile(file).filter((s) => !s.parent)
    if (name === 'default') return this.defaultExportOf(file)
    return top.find((s) => s.name === name) ?? null
  }

  /** Call sites of a symbol (calls, `new`, JSX) with the declaration that contains each one. */
  async callers(symbol: SymbolRow): Promise<Caller[]> {
    const { usages } = await this.usagesOf(symbol)
    return usages
      .filter(
        (usage) =>
          CALL_KINDS.has(usage.ref.kind) && usage.class !== 'name-only',
      )
      .map(({ ref, class: cls }) => ({
        ref,
        class: cls,
        filePath: ref.filePath,
        caller: ref.enclosingSymbol
          ? (this.ctx.store.symbolsByQualifiedName(
              ref.enclosingSymbol,
              ref.filePath,
            )[0] ?? null)
          : null,
      }))
  }

  /** Files that depend on `filePath` through imports, transitively up to `depth` levels. */
  dependentsOf(filePath: string, depth: number): Map<string, number> {
    const found = new Map<string, number>()
    let frontier = [filePath]
    for (let level = 1; level <= depth && frontier.length; level++) {
      const next: string[] = []
      for (const file of frontier) {
        for (const row of this.importersOfFile(file)) {
          if (row.filePath === filePath || found.has(row.filePath)) continue
          found.set(row.filePath, level)
          next.push(row.filePath)
        }
      }
      frontier = next
    }
    return found
  }
}

/**
 * True when a declaration can be called by bare name from inside `from`: it is top-level, or
 * nested directly in `from` or one of its enclosing declarations (not a member of some other
 * type, such as a property of a props interface with the same name).
 */
function visibleFrom(candidate: SymbolRow, from: SymbolRow): boolean {
  if (!candidate.parent) return true
  const scope = from.qualifiedName
  return scope === candidate.parent || scope.startsWith(`${candidate.parent}.`)
}

/** The most deeply nested candidate (innermost scope wins over top-level). */
function closest(candidates: SymbolRow[]): SymbolRow {
  return [...candidates].sort(
    (a, b) => (b.parent?.length ?? 0) - (a.parent?.length ?? 0),
  )[0]!
}

/** The class/struct a member belongs to (`Repo.load` → `Repo`), or null for top-level symbols. */
function ownerOf(symbol: SymbolRow): string | null {
  if (!symbol.parent) return null
  const owner = symbol.qualifiedName.slice(
    0,
    symbol.qualifiedName.lastIndexOf('.'),
  )
  return owner || null
}

const KIND_ORDER = [
  'class',
  'interface',
  'struct',
  'trait',
  'type',
  'enum',
  'function',
  'method',
]

/** Exported first, then type-level kinds, then shallow declarations, then shorter paths. */
function rank(symbols: SymbolRow[]): SymbolRow[] {
  const kindRank = (kind: string) => {
    const index = KIND_ORDER.indexOf(kind)
    return index < 0 ? KIND_ORDER.length : index
  }
  return [...symbols].sort(
    (a, b) =>
      Number(b.exported) - Number(a.exported) ||
      Number(Boolean(a.parent)) - Number(Boolean(b.parent)) ||
      kindRank(a.kind) - kindRank(b.kind) ||
      a.filePath.length - b.filePath.length ||
      a.filePath.localeCompare(b.filePath),
  )
}

function readLines(absPath: string): string[] {
  try {
    return readFileSync(absPath, 'utf8').split('\n')
  } catch {
    return []
  }
}

function dedupe(symbols: SymbolRow[]): SymbolRow[] {
  return [...new Map(symbols.map((s) => [s.id, s])).values()]
}
