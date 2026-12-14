import type { Config } from 'src/config/schema'
import type { IndexContext } from 'src/core/context'
import { isGeneratedPath, isTestPath, matchesAny } from 'src/core/pathClasses'
import type { SymbolRow } from 'src/store/schema'

/** Declarations worth a summary: callables and types. Fields, constants and variables are not. */
export const SUMMARY_KINDS = new Set([
  'function',
  'method',
  'class',
  'interface',
  'struct',
  'trait',
  'enum',
  'type',
  'module',
])

/**
 * The filter applied before any model call: no doc comment (checked by the store query), a
 * summarisable kind, not test, generated or excluded code, and exported or at least
 * `min_lines` long.
 */
export function isEligible(config: Config, symbol: SymbolRow): boolean {
  const options = config.addons.summaries
  if (!SUMMARY_KINDS.has(symbol.kind)) return false
  if (isTestPath(config, symbol.filePath)) return false
  if (isGeneratedPath(config, symbol.filePath)) return false
  if (matchesAny(options.exclude_patterns, symbol.filePath)) return false
  return (
    symbol.exported ||
    symbol.endLine - symbol.startLine + 1 >= options.min_lines
  )
}

/** Symbols still needing a summary, exported ones first, one per distinct content. */
export function summaryCandidates(ctx: IndexContext): SymbolRow[] {
  const seen = new Set<string>()
  return ctx.store
    .symbolsWithoutSummary()
    .filter((symbol) => isEligible(ctx.ws.config, symbol))
    .sort((a, b) => Number(b.exported) - Number(a.exported))
    .filter((symbol) => {
      if (seen.has(symbol.contentHash)) return false
      seen.add(symbol.contentHash)
      return true
    })
}
