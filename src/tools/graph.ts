import { isTestPath } from 'src/core/pathClasses'
import { z } from 'zod'
import { handleOf } from 'src/core/resolve'
import type { SymbolRow } from 'src/store/schema'
import { loc, moreLine } from './format'
import { defineTool, describe, type ToolContext, type ToolOutput } from './tool'

const input = {
  target: z
    .string()
    .min(1)
    .describe(
      'Symbol handle (`path#Name`) or name; for impact mode also a file path',
    ),
  mode: z
    .enum(['calls', 'impact'])
    .default('calls')
    .describe(
      'calls: caller/callee tree; impact: files and tests affected by changing the target',
    ),
  direction: z
    .enum(['callers', 'callees', 'both'])
    .default('both')
    .describe('calls mode only'),
  depth: z.number().int().min(1).max(5).default(2).describe('Levels to follow'),
  limit: z
    .number()
    .int()
    .positive()
    .max(500)
    .default(60)
    .describe('Maximum lines per section'),
  include_unresolved: z
    .boolean()
    .default(false)
    .describe(
      'List calls that could not be linked (methods on local values, dynamic calls); counted otherwise',
    ),
}

type Input = z.infer<z.ZodObject<typeof input>>

export const graphTool = defineTool({
  name: 'graph',
  title: 'Call graph and impact',
  nudge:
    'callers and callees to depth N, or mode "impact" for the files and tests affected by changing a symbol or file. Instead of following calls by hand.',
  description:
    'Callers and callees of a symbol to depth N (links resolved through imports; unresolved and external calls are labelled), or, with mode "impact", the files that depend on the target through imports (transitively) and the tests among them. Use to trace control flow or plan a change.',
  input,
  positional: 'target',
  freshness: () => 'repo',
  run: (tc, args) =>
    args.mode === 'impact' ? impact(tc, args) : calls(tc, args),
})

async function calls(tc: ToolContext, args: Input): Promise<ToolOutput> {
  const [symbol] = tc.resolver.findSymbols(args.target, 1)
  if (!symbol)
    return {
      text: `No symbol matches ${JSON.stringify(args.target)}. Try search with mode "symbol".`,
    }
  const lines = [describe(tc, symbol)]
  if (args.direction !== 'callers') {
    lines.push('', 'Calls (callees):')
    const { lines: tree, hidden } = calleeTree(
      tc,
      symbol,
      args.depth,
      args.include_unresolved,
    )
    lines.push(...limited(tree, args.limit))
    if (hidden)
      lines.push(
        `  (+${hidden} unresolved calls on local values not shown; include_unresolved=true lists them)`,
      )
  }
  if (args.direction !== 'callees') {
    lines.push('', 'Called by (callers):')
    lines.push(...limited(await callerTree(tc, symbol, args.depth), args.limit))
  }
  return { text: lines.join('\n'), files: [symbol.filePath] }
}

function limited(lines: string[], limit: number): string[] {
  if (lines.length === 0) return ['  (none found)']
  return [
    ...lines.slice(0, limit),
    ...moreLine(
      Math.min(lines.length, limit),
      lines.length,
      'lower "depth" or raise "limit"',
    ),
  ]
}

function calleeTree(
  tc: ToolContext,
  root: SymbolRow,
  depth: number,
  includeUnresolved: boolean,
): { lines: string[]; hidden: number } {
  const lines: string[] = []
  let hidden = 0
  const visit = (symbol: SymbolRow, level: number, seen: Set<number>) => {
    for (const { ref, link } of tc.resolver.callees(symbol)) {
      const indent = '  '.repeat(level)
      const at = loc(ref.filePath, ref.line)
      const name = ref.qualifier ? `${ref.qualifier}.${ref.name}` : ref.name
      if (!('symbol' in link)) {
        if (link.kind === 'unresolved' && !includeUnresolved) {
          hidden++
          continue
        }
        lines.push(`${indent}→ ${name}  (${link.kind})  at ${at}`)
        continue
      }
      const repeat = seen.has(link.symbol.id) ? '  (already shown)' : ''
      lines.push(
        `${indent}→ ${handleOf(link.symbol)}  (${link.kind})  at ${at}${repeat}`,
      )
      if (repeat || level >= depth) continue
      visit(link.symbol, level + 1, new Set([...seen, link.symbol.id]))
    }
  }
  visit(root, 1, new Set([root.id]))
  return { lines, hidden }
}

async function callerTree(
  tc: ToolContext,
  root: SymbolRow,
  depth: number,
): Promise<string[]> {
  const lines: string[] = []
  const visit = async (symbol: SymbolRow, level: number, seen: Set<number>) => {
    for (const {
      ref,
      caller,
      filePath,
      class: cls,
    } of await tc.resolver.callers(symbol)) {
      const indent = '  '.repeat(level)
      const at = loc(filePath, ref.line)
      if (!caller) {
        lines.push(`${indent}← ${filePath} (module level)  at ${at}  [${cls}]`)
        continue
      }
      const repeat = seen.has(caller.id) ? '  (already shown)' : ''
      lines.push(`${indent}← ${handleOf(caller)}  at ${at}  [${cls}]${repeat}`)
      if (repeat || level >= depth) continue
      await visit(caller, level + 1, new Set([...seen, caller.id]))
    }
  }
  await visit(root, 1, new Set([root.id]))
  return lines
}

async function impact(tc: ToolContext, args: Input): Promise<ToolOutput> {
  const isPath =
    !args.target.includes('#') && tc.ctx.store.getFile(args.target) !== null
  const symbol = isPath ? null : tc.resolver.findSymbols(args.target, 1)[0]
  const file = isPath ? args.target : symbol?.filePath
  if (!file)
    return { text: `No symbol or file matches ${JSON.stringify(args.target)}.` }

  const dependents = tc.resolver.dependentsOf(file, args.depth)
  const callerFiles = symbol
    ? new Set(
        (await tc.resolver.callers(symbol))
          .map((c) => c.filePath)
          .filter((p) => p !== file),
      )
    : new Set<string>()
  const affected = new Map(dependents)
  for (const path of callerFiles) if (!affected.has(path)) affected.set(path, 1)
  const tests = isTest(tc, [...affected.keys(), file])

  const header = symbol ? describe(tc, symbol) : `File ${file}`
  const rows = [...affected.entries()].sort(
    (a, b) => a[1] - b[1] || a[0].localeCompare(b[0]),
  )
  const lines = [
    header,
    '',
    `Affected files: ${rows.length} (level 1 = imports the target directly${symbol ? ' or calls it' : ''})`,
    ...rows
      .slice(0, args.limit)
      .map(
        ([path, level]) =>
          `  ${level}  ${path}${tests.has(path) ? '  (test)' : ''}`,
      ),
    ...moreLine(
      Math.min(rows.length, args.limit),
      rows.length,
      'lower "depth"',
    ),
    '',
    `Tests to run: ${tests.size ? [...tests].sort().join(', ') : '(none found by test_file_patterns)'}`,
  ]
  return { text: lines.join('\n'), files: [file] }
}

/** Paths matching the configured test file patterns. */
function isTest(tc: ToolContext, paths: string[]): Set<string> {
  return new Set(paths.filter((path) => isTestPath(tc.ctx.ws.config, path)))
}
