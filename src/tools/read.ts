import { z } from 'zod'
import { handleOf } from 'src/core/resolve'
import { SourceLines } from './format'
import {
  defineTool,
  describe,
  type ToolContext,
  type ToolOutput,
  defaultPrecise,
} from './tool'

const input = {
  target: z
    .string()
    .min(1)
    .describe(
      '`path#Symbol.name`, `path:10-40`, `path:25`, a file path, or a bare symbol name',
    ),
  context: z
    .number()
    .int()
    .min(0)
    .max(200)
    .default(0)
    .describe('Extra lines before and after a symbol or line'),
  max_lines: z
    .number()
    .int()
    .positive()
    .max(2000)
    .default(400)
    .describe('Maximum lines returned'),
  precise: z
    .boolean()
    .optional()
    .describe(
      "Symbol reads only: add the language server's type information for the symbol (addons.lsp)",
    ),
}

type Input = z.infer<z.ZodObject<typeof input>>

/** A parsed `read` target. */
export type ReadTarget =
  | { kind: 'range'; path: string; start: number; end: number | null }
  | { kind: 'file'; path: string }
  | { kind: 'symbol'; query: string }

/** `path:10-40`, `path:25`, `path#Name`, a path with an extension, or a bare name. */
export function parseReadTarget(target: string): ReadTarget {
  const range = /^(.+?):(\d+)(?:-(\d+))?$/.exec(target)
  if (range) {
    return {
      kind: 'range',
      path: range[1]!,
      start: Number(range[2]),
      end: range[3] ? Number(range[3]) : null,
    }
  }
  if (target.includes('#')) return { kind: 'symbol', query: target }
  if (target.includes('/') || /\.[A-Za-z0-9]+$/.test(target))
    return { kind: 'file', path: target }
  return { kind: 'symbol', query: target }
}

export const readTool = defineTool({
  name: 'read',
  title: 'Read code',
  nudge:
    'numbered lines of one symbol by handle (path#Class.method), a line range (path:10-40) or a file. Instead of cat, head or sed -n.',
  description:
    'Read numbered source lines from disk: a symbol by handle (`path#Class.method`) or name, a line range (`path:10-40`), a line with context (`path:25`), or a whole file. Symbol reads include the doc comment above the declaration. Use instead of cat/sed.',
  input,
  positional: 'target',
  freshness: (args) => {
    const target = parseReadTarget(args.target)
    if (target.kind === 'symbol')
      return target.query.includes('#') ? [target.query.split('#')[0]!] : 'repo'
    return target.path.includes('/') ? [target.path] : 'repo'
  },
  run: async (tc, args) => {
    const target = parseReadTarget(args.target)
    if (target.kind === 'symbol') {
      args.precise =
        args.precise === undefined ? defaultPrecise(tc.ctx.ws) : args.precise
      return readSymbol(tc, args, target.query)
    }
    if (target.kind === 'file' && looksLikeQualifiedName(tc, target.path))
      return readSymbol(tc, args, target.path)
    const source = new SourceLines(tc.ctx.ws.root)
    if (!(await Bun.file(`${tc.ctx.ws.root}/${target.path}`).exists()))
      return {
        text: `${target.path} does not exist. Use search with mode "path" to find files.`,
      }
    if (target.kind === 'file')
      return numbered(
        source,
        target.path,
        1,
        Number.MAX_SAFE_INTEGER,
        args.max_lines,
      )
    const end = target.end ?? target.start
    const pad = target.end === null ? Math.max(args.context, 20) : args.context
    return numbered(
      source,
      target.path,
      target.start - pad,
      end + pad,
      args.max_lines,
    )
  },
})

/** `Class.method` without a slash that is not an indexed file is a qualified symbol name. */
function looksLikeQualifiedName(tc: ToolContext, path: string): boolean {
  return !path.includes('/') && tc.ctx.store.getFile(path) === null
}

async function readSymbol(
  tc: ToolContext,
  args: Input,
  query: string,
): Promise<ToolOutput> {
  const candidates = tc.resolver.findSymbols(query, 8)
  const [symbol, ...others] = candidates
  if (!symbol)
    return {
      text: `No symbol matches ${JSON.stringify(query)}. Try search with mode "symbol".`,
    }
  const source = new SourceLines(tc.ctx.ws.root)
  const lines = await source.lines(symbol.filePath)
  const start = docStart(lines, symbol.startLine) - args.context
  const body = await numbered(
    source,
    symbol.filePath,
    start,
    symbol.endLine + args.context,
    args.max_lines,
  )
  const notes: string[] = []
  const typeLines: string[] = []
  if (args.precise) {
    const answer = await tc.addons.lsp.hover(symbol)
    if (!answer.ok) notes.push(`Type information unavailable: ${answer.reason}`)
    else if (answer.value)
      typeLines.push(
        `Type (${answer.server}):`,
        ...answer.value
          .split('\n')
          .slice(0, MAX_TYPE_LINES)
          .map((l) => `  ${l}`),
      )
  }
  const header = describe(tc, symbol)
  const alternatives = query.includes('#')
    ? []
    : others.map(
        (s) => `  ${handleOf(s)}  (${s.kind}, ${s.filePath}:${s.nameLine})`,
      )
  return {
    text: [
      header,
      ...typeLines,
      body.text,
      ...(alternatives.length
        ? ['', `Other matches for "${query}":`, ...alternatives]
        : []),
    ].join('\n'),
    files: [symbol.filePath],
    notes,
  }
}

/** Longest hover text shown by a precise read. */
const MAX_TYPE_LINES = 15

/** First line of the comment/decorator block directly above `startLine` (1-based). */
function docStart(lines: string[], startLine: number): number {
  let line = startLine
  while (line > 1) {
    const previous = (lines[line - 2] ?? '').trim()
    if (!/^(\/\/|\/\*|\*|#|@|"""|''')/.test(previous) || previous === '') break
    line--
  }
  return line
}

async function numbered(
  source: SourceLines,
  path: string,
  from: number,
  to: number,
  maxLines: number,
): Promise<ToolOutput> {
  const lines = await source.lines(path)
  const total = lines.at(-1) === '' ? lines.length - 1 : lines.length
  const start = Math.max(1, from)
  const end = Math.min(total, to)
  if (start > end)
    return { text: `${path} has ${total} lines; nothing at ${from}-${to}.` }
  const last = Math.min(end, start + maxLines - 1)
  const width = String(last).length
  const body = []
  for (let n = start; n <= last; n++)
    body.push(`${String(n).padStart(width)}│ ${lines[n - 1] ?? ''}`)
  const cut =
    last < end
      ? [`… ${end - last} more lines; continue with ${path}:${last + 1}-${end}`]
      : []
  return {
    text: [`${path}:${start}-${last} (of ${total})`, ...body, ...cut].join(
      '\n',
    ),
    files: [path],
  }
}
