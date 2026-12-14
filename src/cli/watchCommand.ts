import { createToolContext } from 'src/tools'
import { openWorkspaceIndex } from './openContext'
import { startSession } from './session'

/**
 * Runs the workspace session (watcher and config reloading) in the foreground until
 * SIGINT/SIGTERM. Prints one line per event (`role leader`, `ready`, `marked <n>`,
 * `fresh <n>`) so scripts and tests can follow it. `serve` runs the same session alongside
 * the MCP server.
 */
export async function watchCommand(options: { cwd: string }): Promise<number> {
  const ctx = await openWorkspaceIndex(options.cwd)
  const session = startSession(createToolContext(ctx), {
    onRole: (role) => console.log(`role ${role}`),
    onReady: (report) => console.log(`ready indexed=${report.indexed.length}`),
    onMarked: (paths) => console.log(`marked ${paths.length}`),
    onFresh: (report) =>
      console.log(
        `fresh indexed=${report.indexed.length} removed=${report.removed.length}`,
      ),
    onEnriched: (report) =>
      console.log(
        `enriched summaries=${report.summaries?.ok ?? 0} embeddings=${report.embeddings?.embedded ?? 0}`,
      ),
  })
  if (session.watcher.currentRole === 'follower') console.log('role follower')

  await new Promise<void>((resolve) => {
    process.once('SIGINT', resolve)
    process.once('SIGTERM', resolve)
  })
  await session.stop()
  ctx.store.close()
  return 0
}
