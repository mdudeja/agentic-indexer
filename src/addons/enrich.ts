import type { IndexContext } from 'src/core/context'
import type { Resolver } from 'src/core/resolve'
import { logWarning } from 'src/utils/logger'
import type { ProgressListener } from './progress'
import { runEmbeddingJob, type EmbeddingJobReport } from './embeddings/job'
import { runSummaryJob, type SummaryJobReport } from './summaries/job'

export type EnrichOptions = {
  /** Run summaries even if disabled in config (CLI `enrich --summaries`); default: when enabled. */
  summaries?: boolean
  embeddings?: boolean
  limit?: number
  dryRun?: boolean
  shouldStop?: () => boolean
  onProgress?: ProgressListener
}

export type EnrichReport = {
  summaries: SummaryJobReport | null
  embeddings: EmbeddingJobReport | null
}

/** Meta key holding the last enrichment report, shown by `status`. */
export const LAST_ENRICH_KEY = 'addons_last_run'

/**
 * Runs the enrichment jobs that are enabled: summaries first, because the embedded text
 * includes them, then embeddings. Never part of indexing; callers run it in the background.
 */
export async function runEnrichment(
  ctx: IndexContext,
  resolver: Resolver,
  options: EnrichOptions = {},
): Promise<EnrichReport> {
  const { addons } = ctx.ws.config
  const jobOptions = {
    limit: options.limit,
    dryRun: options.dryRun,
    shouldStop: options.shouldStop,
    onProgress: options.onProgress,
  }
  const report: EnrichReport = { summaries: null, embeddings: null }
  if (options.summaries ?? addons.summaries.enabled)
    report.summaries = await runSummaryJob(ctx, resolver, jobOptions)
  if (
    !options.shouldStop?.() &&
    (options.embeddings ?? addons.embeddings.enabled)
  )
    report.embeddings = await runEmbeddingJob(ctx, jobOptions)
  if (!options.dryRun)
    ctx.store.setMeta(
      LAST_ENRICH_KEY,
      JSON.stringify({ at: Date.now(), ...report }),
    )
  return report
}

/** True when any background enrichment is enabled in config. */
export function enrichmentEnabled(ctx: IndexContext): boolean {
  const { addons } = ctx.ws.config
  return addons.summaries.enabled || addons.embeddings.enabled
}

/**
 * Runs enrichment in the background for the watcher leader: one run at a time, and a
 * request during a run schedules exactly one more. Only the leader enriches, so several
 * `serve` processes on one workspace never pay for the same model calls twice.
 */
export class BackgroundEnricher {
  private running: Promise<void> | null = null
  private again = false
  private stopped = false

  constructor(
    private readonly ctx: IndexContext,
    private readonly resolver: Resolver,
    private readonly onDone?: (report: EnrichReport) => void,
  ) {}

  /** Requests a run (no-op when nothing is enabled). */
  schedule(): void {
    if (this.stopped || !enrichmentEnabled(this.ctx)) return
    if (this.running) {
      this.again = true
      return
    }
    this.running = this.loop().finally(() => {
      this.running = null
    })
  }

  /** Stops after the current model call and waits for the run to end. */
  async stop(): Promise<void> {
    this.stopped = true
    await this.running
  }

  private async loop(): Promise<void> {
    do {
      this.again = false
      try {
        const report = await runEnrichment(this.ctx, this.resolver, {
          shouldStop: () => this.stopped,
        })
        this.onDone?.(report)
      } catch (error) {
        logWarning('[enrich] background run failed', error)
      }
    } while (this.again && !this.stopped)
  }
}
