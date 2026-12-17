import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { TOOLS, runTool, type ToolContext } from 'src/tools'
import { logError } from 'src/utils/logger'
import { version } from '../../package.json'

/** Sent to MCP clients at initialisation: when to use which tool. */
export const SERVER_INSTRUCTIONS = `Code navigation for this workspace. Every answer is checked against the files on disk first, so results are current; a footer appears only when something is degraded (files still being indexed, files that could not be parsed).

Use these tools instead of grep, find, cat or sed:
- map: orientation in an unfamiliar codebase or directory (languages, directories and roles, entry points, most-used symbols).
- outline: declarations of a file, directory or glob with line ranges, signatures and one-line descriptions (doc comments, or generated summaries marked "(summary)"), before reading code.
- search: text or regex over file contents (grouped by file, with the enclosing symbol of each hit), symbol names, or file paths. mode "auto" picks one; mode "semantic" finds declarations by a description of what they do (when embeddings are enabled).
- read: numbered lines by symbol handle (path#Class.method), name, line range (path:10-40) or file. precise=true adds the language server's type for a symbol.
- references: every usage of a symbol grouped by confidence (same file, imported, same package, member by name, name only), importing files, and unlinked text mentions. Use before renaming, changing or deleting. precise=true also asks the language server and shows what it confirms or adds.
- graph: callers and callees to depth N, or mode "impact" for the files and tests affected by changing a symbol or file.
- analyze: dead code (by confidence), coupling between files and directories (with cycles), and git hotspots.
- changes: what changed since a git revision (default: uncommitted work), which declarations changed, how the changed files use each other, and an order to read them in; format "mermaid" draws it. Use after a multi-file edit or to review a branch.
- status: index health and add-ons; status with doctor=true verifies the index against disk.

Symbols are addressed by handles like src/store/db.ts#Repo.save, which search, outline and references print. Lines are 1-based and locations are path:line. When a name matches several symbols, the best match is used and the others are listed; pass a handle to choose.`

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
