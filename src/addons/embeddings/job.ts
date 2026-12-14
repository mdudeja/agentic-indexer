import type { IndexContext } from 'src/core/context'
import { hashText } from 'src/core/hash'
import { isTestPath } from 'src/core/pathClasses'
import type { SymbolRow } from 'src/store/schema'
import { logInfo, logWarning } from 'src/utils/logger'
import { SUMMARY_KINDS } from 'src/addons/summaries/eligibility'
import { ProviderConfigError } from '../http'
import type { ProgressListener } from '../progress'
import { createEmbeddingProvider, type EmbeddingProvider } from './providers'

/**
 * The text embedded for a symbol: kind, handle, signature and its doc comment or generated
 * summary. Keyed by its hash, so a new summary re-embeds the symbol and nothing else.
 */
export function embeddingText(ctx: IndexContext, symbol: SymbolRow): string {
  const doc = symbol.docstring ?? ctx.store.summaryOf(symbol.contentHash) ?? ''
  return [
    `${symbol.kind} ${symbol.qualifiedName}`,
    symbol.signature ?? '',
    doc,
    symbol.filePath,
  ]
    .filter(Boolean)
    .join('\n')
}

/** Declarations that get vectors: callables and types outside tests. */
export function embeddableSymbols(ctx: IndexContext): SymbolRow[] {
  return ctx.store
    .allSymbols()
    .filter(
      (s) =>
        SUMMARY_KINDS.has(s.kind) && !isTestPath(ctx.ws.config, s.filePath),
    )
}

/** Embeddable symbols grouped by the hash of their embedding text. */
export function symbolsByTextHash(
  ctx: IndexContext,
): Map<string, { text: string; symbols: SymbolRow[] }> {
  const byHash = new Map<string, { text: string; symbols: SymbolRow[] }>()
  for (const symbol of embeddableSymbols(ctx)) {
    const text = embeddingText(ctx, symbol)
    const hash = hashText(text)
    const entry = byHash.get(hash) ?? { text, symbols: [] }
    entry.symbols.push(symbol)
    byHash.set(hash, entry)
  }
  return byHash
}

export type EmbeddingJobOptions = {
  limit?: number
  dryRun?: boolean
  provider?: EmbeddingProvider
  shouldStop?: () => boolean
  /** Receives the job's size, each finished batch and retry waits. */
  onProgress?: ProgressListener
}

export type EmbeddingJobReport = {
  /** Distinct texts without a vector for the configured model. */
  missing: number
  embedded: number
  failed: number
  error: string | null
}

const ORPHAN_TTL_MS = 30 * 24 * 60 * 60 * 1000

/** Embeds every embeddable symbol whose text has no vector yet, in batches. Background only. */
export async function runEmbeddingJob(
  ctx: IndexContext,
  options: EmbeddingJobOptions = {},
): Promise<EmbeddingJobReport> {
  const config = ctx.ws.config.addons.embeddings
  const report: EmbeddingJobReport = {
    missing: 0,
    embedded: 0,
    failed: 0,
    error: null,
  }
  let provider: EmbeddingProvider
  try {
    provider =
      options.provider ??
      createEmbeddingProvider(config, process.env, {
        onRetry: ({ reason, delayMs }) =>
          options.onProgress?.({
            job: 'embeddings',
            kind: 'retry',
            reason,
            delayMs,
          }),
      })
  } catch (error) {
    if (!(error instanceof ProviderConfigError)) throw error
    report.error = error.message
    return report
  }
  const current = symbolsByTextHash(ctx)
  const done = ctx.store.embeddedHashes(provider.model)
  const missing = [...current.entries()].filter(([hash]) => !done.has(hash))
  report.missing = missing.length
  if (options.dryRun) return report

  const todo = missing.slice(0, options.limit ?? missing.length)
  if (todo.length)
    options.onProgress?.({
      job: 'embeddings',
      kind: 'start',
      total: todo.length,
      model: provider.model,
    })
  for (let i = 0; i < todo.length; i += config.batch_size) {
    if (options.shouldStop?.()) break
    const batch = todo.slice(i, i + config.batch_size)
    try {
      const vectors = await provider.embed(batch.map(([, entry]) => entry.text))
      ctx.store.saveEmbeddings(
        batch.map(([textHash], index) => ({
          textHash,
          model: provider.model,
          vector: new Uint8Array(vectors[index]!.buffer),
          createdAt: Date.now(),
        })),
      )
      report.embedded += batch.length
      options.onProgress?.({
        job: 'embeddings',
        kind: 'step',
        done: report.embedded,
        total: todo.length,
        failed: 0,
      })
    } catch (error) {
      report.failed += batch.length
      report.error = (error as Error).message
      logWarning(`[embeddings] ${report.error}`)
      break
    }
  }
  ctx.store.pruneEmbeddings(
    provider.model,
    new Set(current.keys()),
    Date.now() - ORPHAN_TTL_MS,
  )
  logInfo(
    `[embeddings] ${report.embedded} embedded, ${report.missing} were missing`,
  )
  return report
}
