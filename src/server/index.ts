import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { TOOLS, runTool, type ToolContext } from 'src/tools'
import { logError } from 'src/utils/logger'
import { version } from '../../package.json'
import { SERVER_INSTRUCTIONS } from './instructions'
import { PROMPTS } from './prompts'

export { AGENT_INSTRUCTIONS, SERVER_INSTRUCTIONS } from './instructions'

/** An MCP server exposing every tool and prompt over the given index. */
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
  for (const prompt of PROMPTS) {
    server.registerPrompt(
      prompt.name,
      {
        title: prompt.title,
        description: prompt.description,
        argsSchema: prompt.args,
      },
      async (args: Record<string, string | undefined>) => {
        try {
          const text = await prompt.message(tc, args)
          return {
            messages: [
              {
                role: 'user' as const,
                content: { type: 'text' as const, text },
              },
            ],
          }
        } catch (error) {
          logError(`Prompt ${prompt.name} failed`, error)
          throw error
        }
      },
    )
  }
  return server
}
