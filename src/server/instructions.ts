import { TOOLS } from 'src/tools'

/**
 * The two texts that tell an agent when to use which tool, built from each tool's `nudge` so
 * a new tool appears in both: `SERVER_INSTRUCTIONS` (sent by the MCP server) and
 * `AGENT_INSTRUCTIONS` (printed by `agentic-indexer instructions` for CLAUDE.md, AGENTS.md
 * and the like).
 */

const HANDLES =
  'Symbols are addressed by handles like src/store/db.ts#Repo.save, which search, outline and references print and every tool accepts. Lines are 1-based and locations are path:line.'

/** Sent to MCP clients at initialisation: when to use which tool. */
export const SERVER_INSTRUCTIONS = `Code navigation for this workspace. Every answer is checked against the files on disk first, so results are current; a footer appears only when something is degraded (files still being indexed, files that could not be parsed).

Use these tools instead of grep, find, cat or sed:
${TOOLS.map((tool) => `- ${tool.name}: ${tool.nudge}`).join('\n')}

${HANDLES} When a name matches several symbols, the best match is used and the others are listed; pass a handle to choose.`

/** A Markdown block for a project's agent instruction file. */
export const AGENT_INSTRUCTIONS = `## Code navigation: agentic-indexer

This repository is indexed by agentic-indexer, available as MCP tools (server \`agentic-indexer\`) and as a CLI (\`agentic-indexer <tool> --help\`). Answers are checked against the files on disk, so they are current. For code, use these tools instead of grep, find, cat or sed:

${TOOLS.map((tool) => `- \`${tool.name}\`: ${tool.nudge}`).join('\n')}

${HANDLES}
Run \`references\` on a symbol before renaming or deleting it, and \`changes\` after editing several files.
`
