import { runEnrichment, type EnrichReport } from 'src/addons/enrich'
import { ensureFresh } from 'src/core/freshness'
import { Resolver } from 'src/core/resolve'
import { openWorkspaceIndex } from './openContext'
import { createProgressPrinter } from './progress'

export type EnrichCommandOptions = {
  cwd: string
  /** Only these jobs; neither given: the jobs enabled in config. */
  summaries: boolean
  embeddings: boolean
  limit?: number
  dryRun: boolean
  json: boolean
}

/**
 * Brings the index up to date, then runs the enrichment jobs once in the foreground:
 * summaries, then embeddings. `--dry-run` only counts what would be sent to the model.
 */
export async function enrichCommand(
  options: EnrichCommandOptions,
): Promise<number> {
  const ctx = await openWorkspaceIndex(options.cwd)
  try {
    await ensureFresh(ctx, 'repo')
    const only = options.summaries || options.embeddings
    const report = await runEnrichment(ctx, new Resolver(ctx), {
      summaries: only ? options.summaries : undefined,
      embeddings: only ? options.embeddings : undefined,
      limit: options.limit,
      dryRun: options.dryRun,
      onProgress: options.dryRun ? undefined : createProgressPrinter(),
    })
    console.log(
      options.json
        ? JSON.stringify(report, null, 2)
        : formatEnrichReport(report, options.dryRun),
    )
    const failed = report.summaries?.error ?? report.embeddings?.error
    return failed ? 1 : 0
  } finally {
    ctx.store.close()
  }
}

export function formatEnrichReport(
  report: EnrichReport,
  dryRun = false,
): string {
  const lines: string[] = []
  const { summaries, embeddings } = report
  if (!summaries && !embeddings)
    return 'Nothing to do: addons.summaries and addons.embeddings are disabled (pass --summaries or --embeddings to run one anyway).'
  if (summaries) {
    lines.push(
      dryRun
        ? `Summaries: ${summaries.candidates} declarations would be sent to the model.`
        : `Summaries: ${summaries.ok} written, ${summaries.skip} skipped by the model, ${summaries.rejected} rejected, ${summaries.failed} failed (${summaries.candidates} candidates).`,
    )
    if (summaries.written.length)
      lines.push(
        `  Doc comments written into ${summaries.written.length} files.`,
      )
    if (summaries.error) lines.push(`  Stopped: ${summaries.error}`)
  }
  if (embeddings) {
    lines.push(
      dryRun
        ? `Embeddings: ${embeddings.missing} texts would be embedded.`
        : `Embeddings: ${embeddings.embedded} of ${embeddings.missing} missing texts embedded.`,
    )
    if (embeddings.error) lines.push(`  Stopped: ${embeddings.error}`)
  }
  return lines.join('\n')
}
