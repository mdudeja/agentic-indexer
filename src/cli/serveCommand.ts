import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createMcpServer } from 'src/server'
import { createToolContext } from 'src/tools'
import { openWorkspaceIndex } from './openContext'
import { startSession } from './session'

/**
 * Serves every tool over MCP on stdin/stdout until the client disconnects or the process is
 * signalled. Stdout belongs to the protocol: all logging goes to stderr.
 */
export async function serveCommand(options: { cwd: string }): Promise<number> {
  const ctx = await openWorkspaceIndex(options.cwd)
  const tc = createToolContext(ctx)
  const session = startSession(tc)
  const server = createMcpServer(tc)
  const transport = new StdioServerTransport()

  const closed = new Promise<void>((resolve) => {
    transport.onclose = resolve
    process.stdin.once('end', resolve)
    process.once('SIGINT', resolve)
    process.once('SIGTERM', resolve)
  })
  await server.connect(transport)
  await closed
  await server.close().catch(() => {})
  await session.stop()
  await tc.addons.stop()
  ctx.store.close()
  return 0
}
