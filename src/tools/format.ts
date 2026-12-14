import { join } from 'node:path'
import type { IndexContext } from 'src/core/context'
import type { FreshnessReport } from 'src/core/freshness'
import { handleOf } from 'src/core/resolve'
import type { SymbolRow } from 'src/store/schema'

/** `path:line` (1-based), the location format used everywhere. */
export function loc(path: string, line: number): string {
  return `${path}:${line}`
}

/** One-line symbol description: `function src/a.ts#load (exported)  src/a.ts:12  — function load(path)`; generated code is tagged. */
export function describeSymbol(symbol: SymbolRow, generated = false): string {
  const exported = `${symbol.exported ? ' (exported)' : ''}${generated ? ' (generated)' : ''}`
  const signature = symbol.signature ? `  — ${symbol.signature}` : ''
  return `${symbol.kind} ${handleOf(symbol)}${exported}  ${loc(symbol.filePath, symbol.nameLine)}${signature}`
}

/** First `limit` items plus how many were left out. */
export function take<T>(
  items: T[],
  limit: number,
): { shown: T[]; omitted: number } {
  return {
    shown: items.slice(0, limit),
    omitted: Math.max(0, items.length - limit),
  }
}

/** `… showing 20 of 143; <hint>` when something was cut, else nothing. */
export function moreLine(
  shown: number,
  total: number,
  hint?: string,
): string[] {
  if (total <= shown) return []
  return [`… showing ${shown} of ${total}${hint ? `; ${hint}` : ''}`]
}

/** Groups items by a key, keeping first-seen order. */
export function groupBy<T>(
  items: T[],
  key: (item: T) => string,
): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const k = key(item)
    const list = groups.get(k)
    if (list) list.push(item)
    else groups.set(k, [item])
  }
  return groups
}

/** Reads source lines of workspace files on demand, caching each file for one answer. */
export class SourceLines {
  private readonly cache = new Map<string, string[]>()

  constructor(private readonly root: string) {}

  async lines(path: string): Promise<string[]> {
    let lines = this.cache.get(path)
    if (!lines) {
      const text = await Bun.file(join(this.root, path))
        .text()
        .catch(() => '')
      lines = text.split('\n')
      this.cache.set(path, lines)
    }
    return lines
  }

  /** One trimmed source line (1-based), shortened for listings. */
  async line(path: string, line: number, max = 140): Promise<string> {
    const text = ((await this.lines(path))[line - 1] ?? '').trim()
    return text.length > max ? `${text.slice(0, max - 1)}…` : text
  }
}

/** Footer note for files still waiting to be indexed after the freshness budget ran out. */
export function pendingNote(report: FreshnessReport): string[] {
  if (report.pending.length === 0) return []
  const sample = report.pending.slice(0, 5).join(', ')
  const more =
    report.pending.length > 5 ? `, … ${report.pending.length - 5} more` : ''
  return [
    `${report.pending.length} changed files are not indexed yet (${sample}${more}). Text search already covers them; symbol answers may miss them.`,
  ]
}

/** Footer notes for answered files that could not be (fully) parsed or have no language support. */
export function degradedNotes(ctx: IndexContext, paths: string[]): string[] {
  const notes: string[] = []
  for (const path of [...new Set(paths)]) {
    const file = ctx.store.getFile(path)
    if (!file) continue
    if (file.status === 'parse_error')
      notes.push(`${path}: could not be parsed (${file.error}); no symbols.`)
    else if (file.status === 'indexed' && file.error)
      notes.push(
        `${path}: ${file.error}; symbols near the error may be missing.`,
      )
  }
  return notes
}
