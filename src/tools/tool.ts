import { z } from 'zod'
import type { IndexContext } from 'src/core/context'
import { ensureFresh, type FreshnessReport } from 'src/core/freshness'
import { Resolver } from 'src/core/resolve'
import { isGeneratedPath } from 'src/core/generated'
import type { SymbolRow } from 'src/store/schema'
import { degradedNotes, describeSymbol, pendingNote } from './format'

/** What every tool gets: the open index and a resolver bound to it. */
export type ToolContext = {
  ctx: IndexContext
  resolver: Resolver
}

export function createToolContext(ctx: IndexContext): ToolContext {
  return { ctx, resolver: new Resolver(ctx) }
}

/** True when a path is generated code (`generated_patterns`): ranked last and tagged in answers. */
export function isGenerated(tc: ToolContext, path: string): boolean {
  return isGeneratedPath(tc.ctx.ws.config, path)
}

/** One-line description of a symbol, tagged when it is generated code. */
export function describe(tc: ToolContext, symbol: SymbolRow): string {
  return describeSymbol(symbol, isGenerated(tc, symbol.filePath))
}

/** A tool's answer before the trust footer is added. */
export type ToolOutput = {
  text: string
  /** Files the answer is about; degraded ones (parse errors, syntax warnings) get a footer note. */
  files?: string[]
  /** Extra footer notes (only for degraded or partial answers). */
  notes?: string[]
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
  const output = await tool.run(tc, input)
  const footer = [
    ...pendingNote(report),
    ...degradedNotes(tc.ctx, output.files ?? []),
    ...(output.notes ?? []),
  ]
  const text = footer.length
    ? `${output.text}\n\n---\n${footer.join('\n')}`
    : output.text
  tc.ctx.store.recordToolUsage({
    tool: tool.name,
    calledAt: Date.now(),
    durationMs: Math.round(performance.now() - started),
    responseChars: text.length,
  })
  return text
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
