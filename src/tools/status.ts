import { z } from 'zod'
import { indexDbPath } from 'src/core/context'
import { formatDoctorReport, runDoctor } from 'src/core/doctor'
import { StoreIndexReader } from 'src/core/doctor/storeReader'
import { isProcessAlive, staleAfterMs } from 'src/watcher/leadership'
import { defineTool } from './tool'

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
