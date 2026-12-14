import { WorkspaceWatcher } from 'src/watcher/Watcher'
import { openWorkspaceIndex } from './openContext'

/**
 * Runs the workspace watcher in the foreground until SIGINT/SIGTERM. Prints one line per
 * event (`role leader`, `ready`, `marked <n>`, `fresh <n>`) so scripts and tests can follow it.
 * In Phase 4 `serve` runs the same watcher alongside the MCP server.
 */
export async function watchCommand(options: { cwd: string }): Promise<number> {
  const ctx = await openWorkspaceIndex(options.cwd)
  const watcher = new WorkspaceWatcher(ctx, {
    hooks: {
      onRole: (role) => console.log(`role ${role}`),
      onReady: (report) =>
        console.log(`ready indexed=${report.indexed.length}`),
      onMarked: (paths) => console.log(`marked ${paths.length}`),
      onFresh: (report) =>
        console.log(
          `fresh indexed=${report.indexed.length} removed=${report.removed.length}`,
        ),
    },
  })
  if (watcher.currentRole === 'follower') console.log('role follower')

  await new Promise<void>((resolve) => {
    process.once('SIGINT', resolve)
    process.once('SIGTERM', resolve)
  })
  await watcher.stop()
  ctx.store.close()
  return 0
}
