import { z } from 'zod'
import { buildChangeGraph, testsToRun } from 'src/core/changes/changeGraph'
import { describeChanges } from 'src/core/changes/fileChanges'
import { readingOrder } from 'src/core/changes/readingOrder'
import { changedFiles, type ChangedFile } from 'src/core/git'
import { ignoredPaths } from 'src/core/inventory'
import {
  renderChangesDiagram,
  renderJson,
  renderOrder,
  sinceLabel,
  type ChangeReport,
} from './changesFormat'
import { filterPaths } from './search'
import { defineTool, type ToolContext, type ToolOutput } from './tool'

const input = {
  since: z
    .string()
    .min(1)
    .default('HEAD')
    .describe(
      'Git revision to compare the working tree with (commit, branch, tag, checkpoint SHA); untracked files count as added',
    ),
  format: z
    .enum(['order', 'mermaid', 'dot', 'json'])
    .default('order')
    .describe(
      'order: numbered reading order. mermaid: a flowchart with the same numbers (for a PR description). dot: the same graph for Graphviz (`| dot -Tsvg`), for large change sets. json: everything, untruncated, for editors and scripts',
    ),
  direction: z
    .enum(['dependencies-first', 'entry-first'])
    .default('dependencies-first')
    .describe(
      'dependencies-first: start with the files others build on. entry-first: start with the files that use them',
    ),
  path: z
    .string()
    .optional()
    .describe('Only changes to files matching this glob or path prefix'),
  limit: z
    .number()
    .int()
    .positive()
    .max(2000)
    .optional()
    .describe(
      'Maximum steps (order) or nodes (mermaid, dot) shown; default 50, or 500 for dot',
    ),
}

type Input = z.infer<z.ZodObject<typeof input>>

export const changesTool = defineTool({
  name: 'changes',
  title: 'Review changes',
  nudge:
    'what changed since a git revision (default: uncommitted work), which declarations changed, how the changed files use each other, and an order to read them in; format "mermaid" or "dot" draws it. After a multi-file edit, or to review a branch.',
  description:
    'What changed since a git revision (default HEAD, so uncommitted work), which declarations changed in each file, how the changed files use each other, and an order to read them in: each file before the files that use it, changed tests listed with the file they test, and the tests to run. format "mermaid" draws the same graph. Use after a multi-file edit, or to review a branch or checkpoint.',
  input,
  positional: 'since',
  freshness: () => 'repo',
  run: (tc, args) => changes(tc, args),
})

async function changes(tc: ToolContext, args: Input): Promise<ToolOutput> {
  const { ctx, resolver } = tc
  const diff = await changedFiles(ctx.ws.root, args.since)
  if (!diff.ok) return nothing(args, `No changes to show: ${diff.reason}`)
  const files = await inScope(tc, diff.files, args.path)
  if (files.length === 0)
    return nothing(
      args,
      `No changes since ${sinceLabel(args.since, diff.revision)}${args.path ? ` under ${args.path}` : ''}.`,
    )
  const described = await describeChanges(ctx, diff.revision, files)
  const graph = await buildChangeGraph(ctx, resolver, described)
  const report: ChangeReport = {
    since: args.since,
    revision: diff.revision,
    direction: args.direction,
    graph,
    order: readingOrder(graph, args.direction),
    testsToRun: testsToRun(ctx, resolver, described),
  }
  const answered = report.order.steps.flatMap((s) => [...s.files, ...s.tests])
  if (args.format === 'json')
    return { text: renderJson(report), files: answered, format: 'json' }
  const limit = args.limit ?? (args.format === 'dot' ? 500 : 50)
  if (args.format === 'order')
    return { text: renderOrder(report, limit), files: answered }
  return {
    text: renderChangesDiagram(report, args.format, limit),
    files: answered,
    format: args.format === 'dot' ? 'dot' : undefined,
  }
}

/** A "nothing to show" answer; JSON callers get it as `{ version, since, message }`. */
function nothing(args: Input, message: string): ToolOutput {
  if (args.format !== 'json') return { text: message }
  return {
    text: JSON.stringify({ version: 1, since: args.since, message }, null, 2),
    format: 'json',
  }
}

/** Changed files the index covers (config and gitignore rules apply), matching the path filter. */
async function inScope(
  tc: ToolContext,
  files: ChangedFile[],
  filter?: string,
): Promise<ChangedFile[]> {
  const ignored = await ignoredPaths(
    tc.ctx.ws,
    files.map((f) => f.path),
  )
  const matching = new Set(
    filterPaths(
      files.flatMap((f) => [f.path, ...(f.oldPath ? [f.oldPath] : [])]),
      filter,
    ),
  )
  return files.filter(
    (f) =>
      !ignored.has(f.path) &&
      (matching.has(f.path) || (f.oldPath && matching.has(f.oldPath))),
  )
}
