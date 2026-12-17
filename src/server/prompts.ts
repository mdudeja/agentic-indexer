import { z } from 'zod'
import { runTool, type ToolContext } from 'src/tools'
import { changesTool } from 'src/tools/changes'
import { graphTool } from 'src/tools/graph'
import { mapTool } from 'src/tools/map'
import { referencesTool } from 'src/tools/references'

/**
 * MCP prompts: fixed tasks a person picks from the agent's `/` menu (Claude Code lists them as
 * `/mcp__agentic-indexer__<name>`). Each runs its tools on the server, through `runTool`, and
 * puts their answers in the message followed by a short request, so the output reaches the
 * conversation as it is, current at the moment of the call. Arguments are strings (MCP);
 * the tools' own schemas validate them.
 */

type Args = Record<string, string | undefined>

export type PromptDefinition = {
  name: string
  title: string
  description: string
  args: Record<string, z.ZodType<string | undefined>>
  /** The user message: tool answers, then the request. */
  message(tc: ToolContext, args: Args): Promise<string>
}

const optional = (description: string) =>
  z.string().optional().describe(description)

export const PROMPTS: PromptDefinition[] = [
  {
    name: 'review-changes',
    title: 'Review changes',
    description:
      'What changed since a git revision, in reading order (each file before the files that use it), with a walk-through of the changes.',
    args: {
      since: optional('Git revision to compare with (default HEAD)'),
      format: optional('order (default), mermaid or dot'),
    },
    message: async (tc, args) => {
      const since = args.since || 'HEAD'
      const answer = await runTool(changesTool, tc, {
        since,
        format: args.format || 'order',
      })
      return compose(
        `agentic-indexer \`changes\` since ${since}:`,
        answer,
        'Walk me through these changes in this order, and point out anything that looks risky or unfinished.',
      )
    },
  },
  {
    name: 'map-diagram',
    title: 'Diagram of the codebase',
    description:
      'A diagram of how the directories (or, for small scopes, the files) depend on each other, with a description of the main parts.',
    args: {
      path: optional(
        'Directories to draw, comma-separated (default: the whole workspace)',
      ),
      format: optional('mermaid (default) or dot'),
      depth: optional('Directory levels to split (default 2)'),
    },
    message: async (tc, args) => {
      const answer = await runTool(mapTool, tc, {
        path: paths(args.path),
        format: args.format || 'mermaid',
        ...(args.depth ? { depth: Number(args.depth) } : {}),
      })
      return compose(
        `agentic-indexer \`map\` diagram${args.path ? ` of ${args.path}` : ''}:`,
        answer,
        'Show the diagram above as it is, then describe the main parts and how they depend on each other.',
      )
    },
  },
  {
    name: 'explore',
    title: 'Explore the codebase',
    description:
      'An overview of the codebase or some directories (languages, directories and roles, entry points, most-used symbols), and where to start reading.',
    args: {
      path: optional(
        'Directories to explore, comma-separated (default: the whole workspace)',
      ),
    },
    message: async (tc, args) => {
      const answer = await runTool(mapTool, tc, { path: paths(args.path) })
      return compose(
        `agentic-indexer \`map\`${args.path ? ` of ${args.path}` : ''}:`,
        answer,
        'Using this map and the agentic-indexer tools (outline, read, references), explain how this code is organised and where I should start reading.',
      )
    },
  },
  {
    name: 'before-change',
    title: 'Before changing a symbol',
    description:
      'Everything that uses a symbol and the files and tests affected by changing it, with a summary of what to check.',
    args: {
      symbol: z
        .string()
        .describe('Symbol handle (path#Name) or name to change'),
    },
    message: async (tc, args) => {
      const target = args.symbol!
      const usages = await runTool(referencesTool, tc, { target })
      const impact = await runTool(graphTool, tc, { target, mode: 'impact' })
      return compose(
        `agentic-indexer \`references\` and \`graph --mode impact\` for ${target}:`,
        `${usages}\n\n${impact}`,
        'Summarise what depends on this symbol, what a change to it would affect, and which tests to run before and after changing it.',
      )
    },
  },
]

/** `a, b` → `['a', 'b']`; nothing → undefined (the whole workspace). */
function paths(value: string | undefined): string[] | undefined {
  const list = (value ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
  return list.length ? list : undefined
}

/** Heading, the tool output (fenced unless it already is: `dot` for DOT, `text` otherwise), then the request. */
function compose(heading: string, output: string, request: string): string {
  const language = output.startsWith('digraph') ? 'dot' : 'text'
  const body = output.startsWith('```')
    ? output
    : `\`\`\`${language}\n${output}\n\`\`\``
  return `${heading}\n\n${body}\n\n${request}`
}
