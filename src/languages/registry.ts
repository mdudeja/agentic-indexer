import { readFileSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { getQueryPath, getWasmPath } from 'tree-sitter-wasm'
import { Language, Parser, Query } from 'web-tree-sitter'
import {
  EXTRACT_LOGIC_VERSION,
  extractFacts,
  type ResolvedPack,
} from 'src/core/extract'
import type {
  Extractor,
  ExtractResult,
  ResolvedImport,
} from 'src/core/extractor'
import type { DocCommentStyle, LanguagePack } from './types'

type LoadedPack = { parser: Parser; query: Query; pack: ResolvedPack }

let parserInit: Promise<void> | null = null

/** Version of the upstream grammar/query package; its `exports` hide package.json, so it is read from disk. */
const UPSTREAM_VERSION: string = JSON.parse(
  readFileSync(
    join(
      dirname(Bun.resolveSync('tree-sitter-wasm', import.meta.dir)),
      'package.json',
    ),
    'utf8',
  ),
).version

/** Initialises the tree-sitter WASM runtime once per process. */
function initParser(): Promise<void> {
  parserInit ??= Parser.init()
  return parserInit
}

/** Resolved pack fields that shape stored facts, serialisable for the version hash. */
function extractionSettings(pack: ResolvedPack): Record<string, unknown> {
  const {
    resolveImport: _resolve,
    packageScope: _scope,
    docComment: _docComment,
    ...rest
  } = pack
  return Object.fromEntries(
    Object.entries(rest).map(([key, value]) => [
      key,
      typeof value === 'function' ? value.toString() : value,
    ]),
  )
}

/** Applies a pack's `normalizeSource`, refusing rewrites that would move positions. */
function normalize(pack: ResolvedPack, text: string): string {
  if (!pack.normalizeSource) return text
  const normalized = pack.normalizeSource(text)
  if (normalized.length !== text.length)
    throw new Error(
      `normalizeSource of "${pack.id}" changed the text length; it must keep positions`,
    )
  return normalized
}

/**
 * All language packs, exposed as an `Extractor`. Grammars and queries load lazily on first
 * use and are cached. A query that fails to compile makes every file of that language a
 * `parse_error` carrying the compile error, so it is visible instead of yielding nothing.
 */
export class PackRegistry implements Extractor {
  readonly version: string
  private readonly byId = new Map<string, LanguagePack>()
  private readonly byExtension = new Map<string, LanguagePack>()
  private readonly loaded = new Map<string, Promise<LoadedPack>>()

  constructor(packs: LanguagePack[]) {
    for (const pack of packs) {
      if (this.byId.has(pack.id))
        throw new Error(`Duplicate language pack "${pack.id}"`)
      this.byId.set(pack.id, pack)
      for (const ext of pack.extensions) {
        const owner = this.byExtension.get(ext)
        if (owner)
          throw new Error(
            `Extension .${ext} claimed by both "${owner.id}" and "${pack.id}"`,
          )
        this.byExtension.set(ext, pack)
      }
    }
    for (const pack of packs) this.chain(pack.id)
    this.version = this.computeVersion()
  }

  get packs(): LanguagePack[] {
    return [...this.byId.values()]
  }

  languageFor(path: string): string | null {
    const ext = extname(path).slice(1).toLowerCase()
    return this.byExtension.get(ext)?.id ?? null
  }

  async extract(
    path: string,
    text: string,
    language: string,
  ): Promise<ExtractResult> {
    const { parser, query, pack } = await this.load(language)
    const source = normalize(pack, text)
    const tree = parser.parse(source)
    if (!tree) throw new Error(`tree-sitter could not parse ${path}`)
    try {
      return extractFacts(tree.rootNode, query, pack, source)
    } finally {
      tree.delete()
    }
  }

  resolveImport(
    fromPath: string,
    specifier: string,
    root: string,
  ): ResolvedImport {
    const language = this.languageFor(fromPath)
    if (!language) return { kind: 'unresolved' }
    const resolve = this.resolved(language).resolveImport
    return resolve
      ? resolve(specifier, { root, fromPath })
      : { kind: 'unresolved' }
  }

  packageScope(path: string): 'directory' | null {
    const language = this.languageFor(path)
    if (!language) return null
    return this.resolved(language).packageScope ?? null
  }

  docCommentFor(path: string): DocCommentStyle | null {
    const language = this.languageFor(path)
    if (!language) return null
    return this.resolved(language).docComment ?? null
  }

  /** Loads (or returns the cached) parser, compiled query and resolved settings for a pack. */
  load(id: string): Promise<LoadedPack> {
    let loading = this.loaded.get(id)
    if (!loading) {
      loading = this.compile(id)
      this.loaded.set(id, loading)
    }
    return loading
  }

  /** Compiles every pack's query; returns the packs that fail with their errors. */
  async checkAll(): Promise<{ id: string; error: string }[]> {
    const failures: { id: string; error: string }[] = []
    for (const id of this.byId.keys()) {
      try {
        await this.load(id)
      } catch (error) {
        failures.push({ id, error: (error as Error).message })
      }
    }
    return failures
  }

  /** The pack with its `extends` chain applied: inherited hooks and settings. */
  resolved(id: string): ResolvedPack {
    const chain = this.chain(id)
    const merged: ResolvedPack = { id }
    for (const pack of chain) {
      for (const key of [
        'docstringStyle',
        'declarationWrappers',
        'localScopes',
        'ignoreRefsIn',
        'keepRead',
        'ownerOf',
        'isExported',
        'collectImports',
        'resolveImport',
        'normalizeSource',
        'packageScope',
        'docComment',
        'freeReadScopes',
      ] as const) {
        if (pack[key] !== undefined) Object.assign(merged, { [key]: pack[key] })
      }
    }
    return merged
  }

  /** Query source for a pack: ancestors first, then its own. */
  querySource(id: string): string {
    return this.chain(id)
      .flatMap((pack) => this.ownQueries(pack))
      .join('\n\n')
  }

  /** Root-first `extends` chain ending with the pack itself. */
  private chain(id: string, seen: string[] = []): LanguagePack[] {
    const pack = this.byId.get(id)
    if (!pack) throw new Error(`Unknown language pack "${id}"`)
    if (seen.includes(id))
      throw new Error(`Cyclic extends: ${[...seen, id].join(' -> ')}`)
    if (!pack.extends) return [pack]
    return [...this.chain(pack.extends, [...seen, id]), pack]
  }

  private ownQueries(pack: LanguagePack): string[] {
    if (!pack.baseline) return pack.queries
    return [readFileSync(getQueryPath(pack.grammar, 'tags' as never), 'utf8')]
  }

  private async compile(id: string): Promise<LoadedPack> {
    const pack = this.byId.get(id)
    if (!pack) throw new Error(`Unknown language pack "${id}"`)
    await initParser()
    const language = await Language.load(getWasmPath(pack.grammar))
    let query: Query
    try {
      query = new Query(language, this.querySource(id))
    } catch (error) {
      throw new Error(
        `query for language "${id}" failed to compile: ${(error as Error).message}`,
      )
    }
    const parser = new Parser()
    parser.setLanguage(language)
    return { parser, query, pack: this.resolved(id) }
  }

  /**
   * Changes whenever extraction output may change: extractor logic, the upstream query
   * package, and each pack's queries, settings and hooks. Hooks are hashed by their source
   * text; `resolveImport` is left out because it runs at query time. Helpers that a hook
   * calls are not covered: bump the pack's `revision` when one changes.
   */
  private computeVersion(): string {
    const fingerprint = JSON.stringify({
      logic: EXTRACT_LOGIC_VERSION,
      upstream: UPSTREAM_VERSION,
      packs: this.packs.map((pack) => ({
        id: pack.id,
        grammar: pack.grammar,
        extensions: pack.extensions,
        revision: pack.revision ?? 0,
        queries: pack.baseline ? 'upstream' : this.querySource(pack.id),
        settings: extractionSettings(this.resolved(pack.id)),
      })),
    })
    return `packs/${Bun.hash.wyhash(fingerprint).toString(16)}`
  }
}
