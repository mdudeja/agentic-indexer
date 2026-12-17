import { parseArgs } from 'node:util'
import type { z } from 'zod'
import { createToolContext, runTool } from 'src/tools'
import type { ToolDefinition } from 'src/tools/tool'
import { UsageError } from './errors'
import { openWorkspaceIndex } from './openContext'

type FieldKind = 'string' | 'number' | 'boolean' | 'enum' | 'array' | 'other'

/** The underlying type of a field, looking through `.optional()` and `.default()`. */
export function fieldKind(schema: z.ZodType): FieldKind {
  let current = schema as unknown as {
    _zod: { def: { type: string; innerType?: unknown } }
  }
  for (;;) {
    const def = current._zod.def
    if (
      (def.type === 'optional' ||
        def.type === 'default' ||
        def.type === 'nullable') &&
      def.innerType
    ) {
      current = def.innerType as typeof current
      continue
    }
    if (['string', 'number', 'boolean', 'enum', 'array'].includes(def.type))
      return def.type as FieldKind
    return 'other'
  }
}

/** CLI flag for an input field: `max_lines` → `--max-lines`. */
export function flagName(field: string): string {
  return field.replace(/_/g, '-')
}

/**
 * Turns CLI arguments into a tool's input: the first positional fills `tool.positional` (every
 * positional, when that field is an array), every field is also accepted as `--kebab-case`
 * (booleans as bare flags, `--no-x` to unset; array fields can be repeated).
 */
export function parseToolArgs(
  tool: ToolDefinition,
  argv: string[],
): { cwd?: string; input: Record<string, unknown> } {
  const fields = Object.entries(tool.input)
  const options: Record<
    string,
    { type: 'string' | 'boolean'; multiple?: boolean }
  > = {
    cwd: { type: 'string' },
  }
  for (const [field, schema] of fields) {
    const kind = fieldKind(schema as z.ZodType)
    options[flagName(field)] = {
      type: kind === 'boolean' ? 'boolean' : 'string',
      ...(kind === 'array' ? { multiple: true } : {}),
    }
    if (kind === 'boolean')
      options[`no-${flagName(field)}`] = { type: 'boolean' }
  }
  const { values, positionals } = parseArgs({
    args: argv,
    options,
    allowPositionals: true,
    strict: true,
  })
  const input: Record<string, unknown> = {}
  for (const [field, schema] of fields) {
    const kind = fieldKind(schema as z.ZodType)
    const value = values[flagName(field)]
    if (kind === 'boolean' && values[`no-${flagName(field)}`])
      input[field] = false
    if (value === undefined) continue
    input[field] = kind === 'number' ? toNumber(field, value as string) : value
  }
  if (positionals.length === 0)
    return { cwd: values.cwd as string | undefined, input }
  if (!tool.positional)
    throw new UsageError(`${tool.name} takes no positional argument`)
  if (positionalIsArray(tool)) {
    const flagged = (input[tool.positional] as string[] | undefined) ?? []
    input[tool.positional] = [...positionals, ...flagged]
  } else if (positionals.length > 1) {
    throw new UsageError(
      `${tool.name} takes one positional argument, got ${positionals.length}`,
    )
  } else {
    input[tool.positional] = positionals[0]
  }
  return { cwd: values.cwd as string | undefined, input }
}

function positionalIsArray(tool: ToolDefinition): boolean {
  const schema = tool.positional ? tool.input[tool.positional] : undefined
  return schema !== undefined && fieldKind(schema as z.ZodType) === 'array'
}

function toNumber(field: string, value: string): number {
  const number = Number(value)
  if (!Number.isFinite(number))
    throw new UsageError(
      `--${flagName(field)} expects a number, got "${value}"`,
    )
  return number
}

/** Runs one tool from the command line and prints its answer. */
export async function toolCommand(
  tool: ToolDefinition,
  argv: string[],
): Promise<number> {
  const { cwd, input } = parseToolArgs(tool, argv)
  const ctx = await openWorkspaceIndex(cwd ?? process.cwd())
  const tc = createToolContext(ctx)
  try {
    console.log(await runTool(tool, tc, input))
    return 0
  } finally {
    await tc.addons.stop()
    ctx.store.close()
  }
}

/** One line per flag of a tool, for `--help`. */
export function toolUsage(tool: ToolDefinition): string {
  const lines = [
    `Usage: agentic-indexer ${tool.name}${tool.positional ? ` <${tool.positional}${positionalIsArray(tool) ? '...' : ''}>` : ''} [options]`,
    '',
    tool.description,
    '',
    'Options:',
  ]
  for (const [field, schema] of Object.entries(tool.input)) {
    const description = (schema as z.ZodType).description ?? ''
    lines.push(`  --${flagName(field).padEnd(16)} ${description}`)
  }
  lines.push(
    `  --${'cwd'.padEnd(16)} Workspace root (default: current directory)`,
  )
  return lines.join('\n')
}
