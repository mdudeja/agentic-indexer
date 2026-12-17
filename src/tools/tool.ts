import { z } from 'zod'
import { createAddons, type Addons } from 'src/addons'
import type { IndexContext } from 'src/core/context'
import { ensureFresh, type FreshnessReport } from 'src/core/freshness'
import { Resolver } from 'src/core/resolve'
import { isGeneratedPath } from 'src/core/pathClasses'
import type { SymbolRow } from 'src/store/schema'
import { degradedNotes, describeSymbol, pendingNote } from './format'
import type { Workspace } from 'src/config/workspace'

/** What every tool gets: the open index, a resolver bound to it, and the optional add-ons. */
export type ToolContext = {
  ctx: IndexContext
  resolver: Resolver
  addons: Addons
}

export function createToolContext(ctx: IndexContext): ToolContext {
  return { ctx, resolver: new Resolver(ctx), addons: createAddons(ctx) }
}

/** True when a path is generated code (`generated_patterns`): ranked last and tagged in answers. */
export function isGenerated(tc: ToolContext, path: string): boolean {
  return isGeneratedPath(tc.ctx.ws.config, path)
}

/** One-line description of a symbol, tagged when it is generated code. */
export function describe(tc: ToolContext, symbol: SymbolRow): string {
  return describeSymbol(symbol, isGenerated(tc, symbol.filePath))
}

/**
 * First sentence of a symbol's doc comment, or its generated summary marked `(summary)`;
 * null when it has neither.
 */
export function docLine(tc: ToolContext, symbol: SymbolRow): string | null {
  if (symbol.docstring) return firstSentence(symbol.docstring)
  const summary = tc.ctx.store.summaryOf(symbol.contentHash)
  return summary ? `${firstSentence(summary)} (summary)` : null
}

const MAX_DOC_LINE = 160

function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  const end = flat.search(/[.!?](\s|$)/)
  const sentence = end >= 0 ? flat.slice(0, end + 1) : flat
  return sentence.length > MAX_DOC_LINE
    ? `${sentence.slice(0, MAX_DOC_LINE - 1)}…`
    : sentence
}

/** A tool's answer before the trust footer is added. */
export type ToolOutput = {
  text: string
  /** Files the answer is about; degraded ones (parse errors, syntax warnings) get a footer note. */
  files?: string[]
  /** Extra footer notes (only for degraded or partial answers). */
  notes?: string[]
  /**
   * Machine-readable output: the trust footer is added so the text stays valid. JSON (an
   * object) gets a `footer` field, DOT gets `//` comment lines.
   */
  format?: 'json' | 'dot'
}

type Shape = z.ZodRawShape
export type ToolInput<S extends Shape> = z.infer<z.ZodObject<S>>

/**
 * One tool, shared by the MCP server and the CLI. `freshness` names what must be verified
 * against disk before `run` reads the index: specific files, or the whole repository.
 */
export type ToolDefinition<S extends Shape = Shape> = {
  name: string
  title: string
  description: string
  /**
   * One line for the agent instructions (`src/server/instructions.ts`): what the tool answers
   * and which habit it replaces ("Instead of grep, ..."). Lower-case start, ends with a period.
   */
  nudge: string
  input: S
  /** Input field filled by the first positional CLI argument. */
  positional?: keyof S & string
  freshness(input: ToolInput<S>): 'repo' | string[]
  run(tc: ToolContext, input: ToolInput<S>): Promise<ToolOutput>
}

export function defineTool<S extends Shape>(
  definition: ToolDefinition<S>,
): ToolDefinition<S> {
  return definition
}

/** Time a tool may spend bringing the index up to date before answering; the rest is reported as pending. */
export const FRESHNESS_BUDGET_MS = 3000

/**
 * Runs a tool: validates input, brings the relevant part of the index up to date, runs it,
 * and appends a trust footer when something is degraded. Records usage in `tool_usage`.
 */
export async function runTool<S extends Shape>(
  tool: ToolDefinition<S>,
  tc: ToolContext,
  rawInput: unknown,
): Promise<string> {
  const started = performance.now()
  const input = z.object(tool.input).parse(rawInput ?? {}) as ToolInput<S>
  const scope = tool.freshness(input)
  const report = await ensureFresh(
    tc.ctx,
    scope === 'repo' ? 'repo' : { paths: scope },
    {
      budgetMs: FRESHNESS_BUDGET_MS,
    },
  )
  invalidateIfStructureChanged(tc, report)
  await tc.addons.lsp.notifyChanged(report)
  const output = await tool.run(tc, input)
  const footer = [
    ...pendingNote(report),
    ...degradedNotes(tc.ctx, output.files ?? []),
    ...(output.notes ?? []),
  ]
  const text = withFooter(output, footer)
  tc.ctx.store.recordToolUsage({
    tool: tool.name,
    calledAt: Date.now(),
    durationMs: Math.round(performance.now() - started),
    responseChars: text.length,
  })
  return text
}

/** Appends the trust footer in a form that suits the output's format. */
export function withFooter(output: ToolOutput, footer: string[]): string {
  if (footer.length === 0) return output.text
  if (output.format === 'json') {
    const value = JSON.parse(output.text) as Record<string, unknown>
    return JSON.stringify({ ...value, footer }, null, 2)
  }
  if (output.format === 'dot')
    return `${output.text}\n${footer.map((line) => `// ${line}`).join('\n')}`
  return `${output.text}\n\n---\n${footer.join('\n')}`
}

const RESOLUTION_CONFIGS =
  /(^|\/)(tsconfig[^/]*\.json|jsconfig\.json|package\.json|go\.mod|Cargo\.toml)$/

/** Import resolution depends on which files exist and on project configs; drop memoised results when those change. */
export function invalidateIfStructureChanged(
  tc: ToolContext,
  report: FreshnessReport,
): void {
  const structural =
    report.added.length > 0 ||
    report.removed.length > 0 ||
    report.indexed.some((path) => RESOLUTION_CONFIGS.test(path))
  if (structural) tc.resolver.invalidate()
}

/** Returns the default value for the `precise` flag based on the workspace configuration. */
export function defaultPrecise(ws: Workspace): boolean {
  return ws.config.addons.lsp.enabled
}
