import { z } from 'zod'
import { indexDbPath } from 'src/core/context'
import { formatDoctorReport, runDoctor } from 'src/core/doctor'
import { StoreIndexReader } from 'src/core/doctor/storeReader'
import { isProcessAlive, staleAfterMs } from 'src/watcher/leadership'
import { LAST_ENRICH_KEY } from 'src/addons/enrich'
import { symbolsByTextHash } from 'src/addons/embeddings/job'
import { createEmbeddingProvider } from 'src/addons/embeddings/providers'
import { summaryCandidates } from 'src/addons/summaries/eligibility'
import { SUMMARY_PROVIDERS } from 'src/addons/summaries/providers'
import { defineTool, type ToolContext } from './tool'

const input = {
  doctor: z
    .boolean()
    .default(false)
    .describe(
      'Also run the deep correctness check against disk (slower: reads every file)',
    ),
  limit: z
    .number()
    .int()
    .positive()
    .max(500)
    .default(20)
    .describe('Maximum files listed per problem'),
}

export const statusTool = defineTool({
  name: 'status',
  title: 'Index status',
  nudge:
    'index health and add-ons; doctor=true verifies the index against disk. When an answer looks incomplete or wrong.',
  description:
    'Index health: files by status and language, files that could not be (fully) parsed, files still pending, and the watcher. With doctor=true, also verifies the index against disk (recall, stale rows). Use when an answer looks incomplete.',
  input,
  freshness: () => 'repo',
  run: async (tc, args) => {
    const { store, ws, extractor } = tc.ctx
    const files = store.listFiles()
    const byStatus = countBy(files.map((f) => f.status))
    const byLanguage = countBy(
      files.filter((f) => f.language).map((f) => f.language!),
    )
    const failed = files.filter((f) => f.status === 'parse_error')
    const warned = files.filter((f) => f.status === 'indexed' && f.error)
    const pending = store.listDirty()
    const lines = [
      `Workspace: ${ws.root}`,
      `Index: ${indexDbPath(ws)} (extractor ${extractor.version})`,
      `Files: ${files.length} (${format(byStatus)})`,
      `Languages: ${format(byLanguage) || 'none'}`,
      `Watcher: ${watcherLine(store.getLeader())}`,
      `Pending changes: ${
        pending.length
          ? pending
              .slice(0, args.limit)
              .map((m) => m.path)
              .join(', ')
          : 'none'
      }`,
    ]
    lines.push(usageLine(tc))
    lines.push('', ...addonLines(tc))
    if (failed.length) {
      lines.push('', `Could not be parsed (${failed.length}), no symbols:`)
      lines.push(
        ...failed.slice(0, args.limit).map((f) => `  ${f.path}: ${f.error}`),
      )
    }
    if (warned.length) {
      lines.push(
        '',
        `Parsed with syntax errors (${warned.length}), symbols near the errors may be missing:`,
      )
      lines.push(
        ...warned.slice(0, args.limit).map((f) => `  ${f.path}: ${f.error}`),
      )
    }
    if (args.doctor) {
      const report = await runDoctor(
        ws,
        new StoreIndexReader(tc.ctx, tc.resolver),
        { exampleLimit: 5 },
      )
      lines.push('', formatDoctorReport(report))
    }
    return { text: lines.join('\n') }
  },
})

const USAGE_WINDOW_DAYS = 7

/** `Tool calls (last 7 days): 12 (references 5, search 4, read 3)`, from `tool_usage`. */
function usageLine(tc: ToolContext): string {
  const since = Date.now() - USAGE_WINDOW_DAYS * 24 * 60 * 60 * 1000
  const usage = tc.ctx.store.toolUsageSince(since)
  const total = usage.reduce((n, u) => n + u.calls, 0)
  const byTool = usage.map((u) => `${u.tool} ${u.calls}`).join(', ')
  return `Tool calls (last ${USAGE_WINDOW_DAYS} days): ${total}${total ? ` (${byTool})` : ''}`
}

/** One line per add-on: off, or what it covers and how its last run ended. */
function addonLines(tc: ToolContext): string[] {
  const { ctx } = tc
  const { lsp, summaries, embeddings } = ctx.ws.config.addons
  const lines = ['Add-ons:']
  lines.push(
    `  LSP: ${lsp.enabled ? `on (${[...new Set(Object.values(lsp.servers).map((s) => s.command[0]))].join(', ')})` : 'off'}`,
  )
  const last = lastRun(ctx.store.getMeta(LAST_ENRICH_KEY))
  if (!summaries.enabled) lines.push('  Summaries: off')
  else {
    const counts = ctx.store.summaryCounts()
    const remaining = summaryCandidates(ctx).length
    lines.push(
      `  Summaries: on (${summaries.provider} ${summaries.model ?? SUMMARY_PROVIDERS[summaries.provider].model}): ${counts.ok} summarised, ${counts.skip} skipped as trivial, ${counts.rejected} rejected, ${remaining} waiting${summaries.write_to_source ? '; written into source' : ''}`,
    )
    if (last?.summaries?.error)
      lines.push(`    last run stopped: ${last.summaries.error}`)
  }
  if (!embeddings.enabled) lines.push('  Embeddings: off')
  else {
    let model = '?'
    let covered = 0
    const current = symbolsByTextHash(ctx)
    try {
      model = createEmbeddingProvider(embeddings).model
      const stored = ctx.store.embeddedHashes(model)
      covered = [...current.keys()].filter((h) => stored.has(h)).length
    } catch (error) {
      lines.push(`    ${(error as Error).message}`)
    }
    lines.push(
      `  Embeddings: on (${model}): ${covered} of ${current.size} declarations embedded`,
    )
    if (last?.embeddings?.error)
      lines.push(`    last run stopped: ${last.embeddings.error}`)
  }
  if (last)
    lines.push(`  Last enrichment run: ${new Date(last.at).toISOString()}`)
  return lines
}

type LastRun = {
  at: number
  summaries: { error: string | null } | null
  embeddings: { error: string | null } | null
}

function lastRun(raw: string | null): LastRun | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as LastRun
  } catch {
    return null
  }
}

function countBy(values: string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1)
  return counts
}

function format(counts: Map<string, number>): string {
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${n} ${k}`)
    .join(', ')
}

function watcherLine(
  leader: { pid: number; heartbeatAt: number; ready: boolean } | null,
): string {
  if (!leader) return 'none (every query reconciles the whole workspace)'
  const age = Date.now() - leader.heartbeatAt
  if (age > staleAfterMs() || !isProcessAlive(leader.pid))
    return `stale (pid ${leader.pid}); queries reconcile the whole workspace`
  return `pid ${leader.pid}, ${leader.ready ? 'watching' : 'starting'}, heartbeat ${Math.round(age / 1000)}s ago`
}
