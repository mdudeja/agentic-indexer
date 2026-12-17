import { z } from 'zod'
import { handWrittenFirst, isGeneratedPath } from 'src/core/pathClasses'
import type { FileRow, SymbolRow } from 'src/store/schema'
import { filterPaths } from './search'
import { defineTool, docLine, type ToolContext } from './tool'

const input = {
  target: z
    .string()
    .min(1)
    .describe(
      'A file, a directory (outlines every file under it) or a glob such as "src/**/*.ts"',
    ),
  budget: z
    .number()
    .int()
    .positive()
    .default(12000)
    .describe(
      'Maximum characters in the answer; files beyond it are counted, not shown',
    ),
  members: z
    .boolean()
    .default(true)
    .describe('Include class/type members, not just top-level declarations'),
  docs: z
    .boolean()
    .default(true)
    .describe(
      'Append the first sentence of each doc comment, or its generated summary marked "(summary)"',
    ),
}

export const outlineTool = defineTool({
  name: 'outline',
  title: 'Outline files',
  nudge:
    'declarations of a file, directory or glob with line ranges, signatures and one-line descriptions. Instead of opening a file to see what is in it.',
  description:
    'Signature skeleton of a file, directory or glob: every declaration with its line range, kind and signature, nested by parent. Use it to understand a file or folder before reading code, instead of opening whole files.',
  input,
  positional: 'target',
  freshness: (args) => (isSingleFile(args.target) ? [args.target] : 'repo'),
  run: async (tc, args) => {
    const files = handWrittenFirst(
      tc.ctx.ws.config,
      selectFiles(tc, args.target),
      (f) => f.path,
    )
    if (files.length === 0)
      return { text: `No indexed files match ${JSON.stringify(args.target)}.` }
    const lines: string[] = []
    let used = 0
    let shownFiles = 0
    for (const file of files) {
      const block = outlineFile(tc, file, args.members, args.docs)
      const size = block.join('\n').length
      if (shownFiles > 0 && used + size > args.budget) break
      lines.push(...block, '')
      used += size
      shownFiles++
    }
    const omitted = files.length - shownFiles
    if (omitted > 0)
      lines.push(
        `… ${omitted} more files not shown (budget ${args.budget} chars); outline a narrower path`,
      )
    return {
      text: lines.join('\n').trimEnd(),
      files: files.slice(0, shownFiles).map((f) => f.path),
    }
  },
})

function isSingleFile(target: string): boolean {
  return !/[*?{[]/.test(target) && /\.[A-Za-z0-9]+$/.test(target)
}

/** Indexed, readable files for a file path, directory prefix or glob. */
function selectFiles(tc: ToolContext, target: string): FileRow[] {
  const files = tc.ctx.store.listFiles().filter((f) => f.status !== 'skipped')
  const exact = files.find((f) => f.path === target)
  if (exact) return [exact]
  const paths = new Set(
    filterPaths(
      files.map((f) => f.path),
      target,
    ),
  )
  return files.filter((f) => paths.has(f.path))
}

/** Header plus one line per declaration, indented by nesting depth. */
function outlineFile(
  tc: ToolContext,
  file: FileRow,
  members: boolean,
  docs: boolean,
): string[] {
  if (file.status === 'text_only')
    return [`${file.path} (text only, ${file.lineCount} lines)`]
  if (file.status === 'parse_error')
    return [`${file.path} (could not be parsed: ${file.error})`]
  const symbols = tc.ctx.store
    .symbolsInFile(file.path)
    .filter((s) => members || !s.parent)
  const generated = isGeneratedPath(tc.ctx.ws.config, file.path)
    ? ', generated'
    : ''
  const header = `${file.path} (${file.language}, ${file.lineCount} lines, ${symbols.length} declarations${generated})`
  return [
    header,
    ...symbols.map((s) => {
      const doc = docs ? docLine(tc, s) : null
      return `${'  '.repeat(depth(s) + 1)}${describe(s)}${doc ? `  — ${doc}` : ''}`
    }),
  ]
}

function depth(symbol: SymbolRow): number {
  return symbol.parent ? symbol.parent.split('.').length : 0
}

function describe(symbol: SymbolRow): string {
  const range =
    symbol.startLine === symbol.endLine
      ? `${symbol.startLine}`
      : `${symbol.startLine}-${symbol.endLine}`
  const exported = symbol.exported && !symbol.parent ? 'export ' : ''
  return `${range}  ${exported}${symbol.kind} ${symbol.name}  ${symbol.signature ?? ''}`.trimEnd()
}
