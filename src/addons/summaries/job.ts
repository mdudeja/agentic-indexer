import { join } from 'node:path'
import type { IndexContext } from 'src/core/context'
import { ensureFresh } from 'src/core/freshness'
import { hashContent } from 'src/core/hash'
import { handleOf, type Resolver } from 'src/core/resolve'
import type { SymbolRow } from 'src/store/schema'
import { mapLimit } from 'src/utils/async'
import { logInfo, logWarning } from 'src/utils/logger'
import { summaryCandidates } from './eligibility'
import { buildSummaryPrompt, sanitizeSummary } from './prompt'
import { ProviderConfigError } from '../http'
import type { ProgressListener } from '../progress'
import { createSummaryProvider, type SummaryProvider } from './providers'
import { insertDocComments } from './writeBack'

export type SummaryJobOptions = {
  /** At most this many model calls in this run. */
  limit?: number
  /** Count candidates without calling the model. */
  dryRun?: boolean
  /** Replaces the configured provider (tests). */
  provider?: SummaryProvider
  /** Checked between calls; the job stops early when it returns true. */
  shouldStop?: () => boolean
  /** Receives the job's size, each finished call and retry waits. */
  onProgress?: ProgressListener
}

export type SummaryJobReport = {
  candidates: number
  attempted: number
  ok: number
  skip: number
  rejected: number
  failed: number
  /** Files that got doc comments written into them (`write_to_source`). */
  written: string[]
  /** Why the job stopped early, if it did. */
  error: string | null
}

/** Consecutive API failures after which the job gives up (bad key, provider down). */
const MAX_CONSECUTIVE_FAILURES = 3
/** Summaries of content no longer indexed are kept this long (branch switches). */
const ORPHAN_TTL_MS = 30 * 24 * 60 * 60 * 1000

/**
 * Generates summaries for eligible symbols without a doc comment. Runs in the background,
 * never as part of indexing: each result is stored keyed by the declaration's content hash,
 * so unchanged code is never summarised twice. A file that changed since it was indexed is
 * skipped and picked up on a later run.
 */
export async function runSummaryJob(
  ctx: IndexContext,
  resolver: Resolver,
  options: SummaryJobOptions = {},
): Promise<SummaryJobReport> {
  const config = ctx.ws.config.addons.summaries
  const candidates = summaryCandidates(ctx)
  const report: SummaryJobReport = {
    candidates: candidates.length,
    attempted: 0,
    ok: 0,
    skip: 0,
    rejected: 0,
    failed: 0,
    written: [],
    error: null,
  }
  if (options.dryRun || candidates.length === 0) return report

  let provider: SummaryProvider
  try {
    provider =
      options.provider ??
      createSummaryProvider(config, process.env, {
        onRetry: ({ reason, delayMs }) =>
          options.onProgress?.({
            job: 'summaries',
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

  const batch = candidates.slice(0, options.limit ?? candidates.length)
  const sources = new FileSources(ctx)
  const written: SymbolRow[] = []
  let consecutiveFailures = 0
  let done = 0
  options.onProgress?.({
    job: 'summaries',
    kind: 'start',
    total: batch.length,
    model: provider.model,
  })
  const step = () =>
    options.onProgress?.({
      job: 'summaries',
      kind: 'step',
      done: ++done,
      total: batch.length,
      failed: report.failed,
    })
  await mapLimit(batch, config.concurrency, async (symbol) => {
    if (report.error || options.shouldStop?.()) return
    await summarise(symbol)
    step()
  })

  async function summarise(symbol: SymbolRow): Promise<void> {
    const source = await sources.declaration(symbol)
    if (source === null) return
    report.attempted++
    try {
      const callers = (await resolver.callers(symbol))
        .map((c) => (c.caller ? handleOf(c.caller) : c.filePath))
        .filter((handle, i, all) => all.indexOf(handle) === i)
        .slice(0, 5)
      const raw = await provider.generate(
        buildSummaryPrompt({
          symbol,
          language: ctx.store.getFile(symbol.filePath)?.language ?? 'unknown',
          source,
          callers,
        }),
      )
      consecutiveFailures = 0
      const clean =
        raw === null
          ? ({ outcome: 'rejected', reason: 'no answer' } as const)
          : sanitizeSummary(raw, symbol.name)
      report[clean.outcome]++
      ctx.store.saveSummary({
        contentHash: symbol.contentHash,
        summary: clean.outcome === 'ok' ? clean.text : null,
        outcome: clean.outcome,
        model: provider.model,
        createdAt: Date.now(),
      })
      if (clean.outcome === 'ok') written.push(symbol)
    } catch (error) {
      report.failed++
      consecutiveFailures++
      logWarning(`[summaries] ${handleOf(symbol)}: ${(error as Error).message}`)
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES)
        report.error = `stopped after ${consecutiveFailures} failed calls: ${(error as Error).message}`
    }
  }

  if (config.write_to_source)
    report.written = await writeSummariesToSource(ctx, written)
  ctx.store.pruneSummaries(Date.now() - ORPHAN_TTL_MS)
  logInfo(
    `[summaries] ${report.ok} written, ${report.skip} skipped, ${report.rejected} rejected, ${report.failed} failed (${report.candidates} candidates)`,
  )
  return report
}

/**
 * Inserts the summaries as doc comments, one write per file and only if the file still has
 * the indexed hash. The file is then re-indexed through the normal path: its symbols now have
 * doc comments, so they are no longer candidates and nothing is regenerated.
 */
export async function writeSummariesToSource(
  ctx: IndexContext,
  symbols: SymbolRow[],
): Promise<string[]> {
  const byFile = Map.groupBy(symbols, (s) => s.filePath)
  const written: string[] = []
  for (const [path, fileSymbols] of byFile) {
    const style = ctx.extractor.docCommentFor?.(path)
    if (!style) continue
    const abs = join(ctx.ws.root, path)
    const bytes = await Bun.file(abs)
      .bytes()
      .catch(() => null)
    if (!bytes || hashContent(bytes) !== ctx.store.getFile(path)?.hash) continue
    const insertions = fileSymbols.flatMap((symbol) => {
      const text = ctx.store.summaryOf(symbol.contentHash)
      return text ? [{ symbol, text }] : []
    })
    const result = insertDocComments(
      new TextDecoder().decode(bytes),
      style,
      insertions,
    )
    for (const { insertion, reason } of result.skipped)
      logInfo(
        `[summaries] not written above ${path}:${insertion.symbol.startLine}: ${reason}`,
      )
    if (result.written.length === 0) continue
    await Bun.write(abs, result.text)
    await ensureFresh(ctx, { paths: [path] })
    written.push(path)
  }
  return written
}

/** Reads declaration text from disk, only for files whose content still matches the index. */
class FileSources {
  private readonly cache = new Map<string, Promise<string[] | null>>()

  constructor(private readonly ctx: IndexContext) {}

  async declaration(symbol: SymbolRow): Promise<string | null> {
    const lines = await this.lines(symbol.filePath)
    return lines
      ? lines.slice(symbol.startLine - 1, symbol.endLine).join('\n')
      : null
  }

  private lines(path: string): Promise<string[] | null> {
    let cached = this.cache.get(path)
    if (!cached) {
      cached = Bun.file(join(this.ctx.ws.root, path))
        .bytes()
        .then((bytes) =>
          hashContent(bytes) === this.ctx.store.getFile(path)?.hash
            ? new TextDecoder().decode(bytes).split('\n')
            : null,
        )
        .catch(() => null)
      this.cache.set(path, cached)
    }
    return cached
  }
}
