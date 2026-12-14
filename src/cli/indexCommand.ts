import { ensureFresh, type FreshnessReport } from 'src/core/freshness'
import { openWorkspaceIndex } from './openContext'

export type IndexCommandOptions = { cwd: string; json: boolean }

/** Brings the whole index up to date with the working tree and prints a summary. */
export async function indexCommand(
  options: IndexCommandOptions,
): Promise<number> {
  const ctx = await openWorkspaceIndex(options.cwd)
  try {
    const started = performance.now()
    const report = await ensureFresh(ctx, 'repo', { forceFull: true })
    const elapsedMs = Math.round(performance.now() - started)
    const counts = statusCounts(
      ctx.store.listFiles().map((file) => file.status),
    )
    if (options.json) {
      console.log(
        JSON.stringify({ ...summary(report), elapsedMs, counts }, null, 2),
      )
      return 0
    }
    console.log(
      `Indexed ${report.indexed.length}, removed ${report.removed.length} in ${elapsedMs} ms` +
        (ctx.store.rebuilt ? ' (index rebuilt: version changed)' : ''),
    )
    console.log(
      `Files: ${Object.entries(counts)
        .map(([status, count]) => `${count} ${status}`)
        .join(', ')}`,
    )
    return 0
  } finally {
    ctx.store.close()
  }
}

function summary(report: FreshnessReport) {
  return {
    indexed: report.indexed.length,
    removed: report.removed.length,
    pending: report.pending.length,
  }
}

function statusCounts(statuses: string[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const status of statuses) counts[status] = (counts[status] ?? 0) + 1
  return counts
}
