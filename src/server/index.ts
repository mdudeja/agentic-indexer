import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { TOOLS, runTool, type ToolContext } from 'src/tools'
import { logError } from 'src/utils/logger'
import { version } from '../../package.json'
import { SERVER_INSTRUCTIONS } from './instructions'

export { AGENT_INSTRUCTIONS, SERVER_INSTRUCTIONS } from './instructions'

/** An MCP server exposing every tool over the given index. */
export function createMcpServer(tc: ToolContext): McpServer {
  const server = new McpServer(
    { name: 'agentic-indexer', version },
    { instructions: SERVER_INSTRUCTIONS },
  )
  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
      },
      async (args: unknown) => {
        try {
          const text = await runTool(tool, tc, args)
          return { content: [{ type: 'text' as const, text }] }
        } catch (error) {
          logError(`Tool ${tool.name} failed`, error)
          const message = error instanceof Error ? error.message : String(error)
          return {
            content: [
              {
                type: 'text' as const,
                text: `${tool.name} failed: ${message}`,
              },
            ],
            isError: true,
          }
        }
      },
    )
  }
  return server
}
