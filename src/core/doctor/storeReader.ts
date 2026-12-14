import { join } from 'node:path'
import { indexDbPath, type IndexContext } from 'src/core/context'
import { hashContent } from 'src/core/hash'
import { NO_FACTS, type FileFacts } from 'src/store/schema'
import type { IndexedFileInfo, IndexedSymbolInfo, IndexReader } from './types'

/**
 * Doctor's view of the v2 store. Usages are raw name matches over `refs` and `imports` until
 * query-time resolution (`core/resolve.ts`, Phase 4) exists.
 */
export class StoreIndexReader implements IndexReader {
  readonly label: string

  constructor(private readonly ctx: IndexContext) {
    this.label = `v2 index (${indexDbPath(ctx.ws)}, extractor ${ctx.extractor.version})`
  }

  listFiles(): IndexedFileInfo[] {
    return this.ctx.store.listFiles().map(({ path, hash, status }) => ({
      path,
      hash,
      status,
    }))
  }

  symbolsInFile(path: string): IndexedSymbolInfo[] {
    return this.ctx.store.symbolsInFile(path).map((symbol) => ({
      name: symbol.name,
      line: symbol.nameLine,
      exported: symbol.exported,
    }))
  }

  usageFiles(target: { filePath: string; name: string }): Set<string> {
    return this.ctx.store.filesReferencingName(target.name)
  }

  hashContent(bytes: Uint8Array): string {
    return hashContent(bytes)
  }

  /** Re-runs the extractor on the file and counts rows that differ from the stored ones. */
  async reextractDiff(path: string): Promise<number> {
    const row = this.ctx.store.getFile(path)
    if (!row || row.status === 'skipped') return 0
    const text = await Bun.file(join(this.ctx.ws.root, path)).text()
    const fresh = await this.extractFresh(path, text)
    return factsDiff(this.storedFacts(path), fresh)
  }

  close(): void {}

  private async extractFresh(path: string, text: string): Promise<FileFacts> {
    const language = this.ctx.extractor.languageFor(path)
    if (!language) return NO_FACTS
    try {
      return (await this.ctx.extractor.extract(path, text, language)).facts
    } catch {
      return NO_FACTS
    }
  }

  private storedFacts(path: string): FileFacts {
    const { store } = this.ctx
    return {
      symbols: store
        .symbolsInFile(path)
        .map(({ id, filePath, ...fact }) => fact),
      refs: store.refsInFile(path).map(({ id, filePath, ...fact }) => fact),
      imports: store
        .importsInFile(path)
        .map(({ id, filePath, ...fact }) => fact),
    }
  }
}

/** Number of rows present in one fact set but not the other, compared as multisets. */
export function factsDiff(a: FileFacts, b: FileFacts): number {
  return (
    multisetDiff(a.symbols, b.symbols) +
    multisetDiff(a.refs, b.refs) +
    multisetDiff(a.imports, b.imports)
  )
}

function multisetDiff(a: object[], b: object[]): number {
  const counts = new Map<string, number>()
  for (const row of a) bump(counts, canonical(row), 1)
  for (const row of b) bump(counts, canonical(row), -1)
  let diff = 0
  for (const count of counts.values()) diff += Math.abs(count)
  return diff
}

function bump(counts: Map<string, number>, key: string, delta: number): void {
  counts.set(key, (counts.get(key) ?? 0) + delta)
}

/** JSON with sorted keys, so equal rows serialise identically. */
function canonical(row: object): string {
  return JSON.stringify(
    Object.entries(row).sort(([x], [y]) => (x < y ? -1 : 1)),
  )
}
