import { Glob } from 'bun'
import { z } from 'zod'
import {
  searchablePaths,
  searchText,
  type TextHit,
  type TextQuery,
  type TextResult,
} from 'src/core/textSearch'
import { handWrittenFirst } from 'src/core/pathClasses'
import { groupBy, moreLine } from './format'
import { semanticSearch } from 'src/addons/embeddings/search'
import {
  defineTool,
  describe,
  docLine,
  isGenerated,
  type ToolContext,
  type ToolOutput,
} from './tool'

const input = {
  query: z
    .string()
    .min(1)
    .describe('Text, regex, symbol name or path fragment to look for'),
  mode: z
    .enum(['auto', 'text', 'regex', 'symbol', 'path', 'semantic'])
    .default('auto')
    .describe(
      'auto: paths for path-like queries, symbols plus word matches for identifiers, text otherwise. semantic: declarations whose meaning is closest to a description (needs addons.embeddings)',
    ),
  path: z
    .string()
    .optional()
    .describe(
      'Only search files matching this glob or path prefix, e.g. "src/**/*.ts" or "src/api"',
    ),
  limit: z
    .number()
    .int()
    .positive()
    .max(500)
    .default(40)
    .describe('Maximum results'),
  case_sensitive: z
    .boolean()
    .default(false)
    .describe('Text and regex modes only'),
}

type Input = z.infer<z.ZodObject<typeof input>>

export const searchTool = defineTool({
  name: 'search',
  title: 'Search code',
  nudge:
    'symbol names, text or regex over file contents (grouped by file, with the enclosing symbol of each hit), or file paths; mode "semantic" finds declarations by what they do (when embeddings are enabled). Instead of grep, rg or find.',
  description:
    'Find code by text, regex, symbol name or file path. Text and regex search read files on disk (always current), group hits by file and name the enclosing symbol of each hit. Symbol search ranks declarations by relevance and returns handles (`path#Name`) for `read`, `references` and `graph`. Use instead of grep/find.',
  input,
  positional: 'query',
  freshness: () => 'repo',
  run: (tc, args) => {
    switch (resolveMode(args)) {
      case 'symbol':
        return symbolSearch(tc, args)
      case 'path':
        return pathSearch(tc, args)
      case 'semantic':
        return semanticSymbolSearch(tc, args)
      case 'identifier':
        return identifierSearch(tc, args)
      default:
        return textSearch(tc, args, args.mode === 'regex')
    }
  },
})

/** `auto` picks path search for path-like queries, symbols + word hits for identifiers, text otherwise. */
function resolveMode(args: Input): Input['mode'] | 'identifier' {
  if (args.mode !== 'auto') return args.mode
  if (/\s/.test(args.query)) return 'text'
  if (args.query.includes('/') || /\.[a-z]{1,5}$/i.test(args.query))
    return 'path'
  if (/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(args.query))
    return 'identifier'
  return 'text'
}

/** Filters workspace paths by a glob (`*`, `?`, `{}` present) or a path prefix. */
export function filterPaths(paths: string[], filter?: string): string[] {
  if (!filter) return paths
  if (/[*?{[]/.test(filter)) {
    const glob = new Glob(filter)
    return paths.filter((path) => glob.match(path))
  }
  const prefix = filter.replace(/\/$/, '')
  return paths.filter(
    (path) => path === prefix || path.startsWith(`${prefix}/`),
  )
}

async function textSearch(
  tc: ToolContext,
  args: Input,
  regex: boolean,
  word = false,
): Promise<ToolOutput> {
  const paths = filterPaths(searchablePaths(tc.ctx), args.path)
  const { hits, truncated } = await searchHandWrittenFirst(tc, paths, {
    pattern: args.query,
    regex,
    word,
    caseSensitive: args.case_sensitive || word,
    limit: args.limit,
  })
  if (hits.length === 0)
    return {
      text: `No ${regex ? 'regex' : 'text'} matches for ${JSON.stringify(args.query)} in ${paths.length} files.`,
    }
  return {
    text: renderHits(tc, hits, truncated, args.limit),
    files: hits.map((h) => h.path),
  }
}

/** Searches hand-written files first; generated files only fill what is left of the limit. */
async function searchHandWrittenFirst(
  tc: ToolContext,
  paths: string[],
  query: Omit<TextQuery, 'paths'>,
): Promise<TextResult> {
  const handWritten = paths.filter((p) => !isGenerated(tc, p))
  const generated = paths.filter((p) => isGenerated(tc, p))
  const first = await searchText(tc.ctx, { ...query, paths: handWritten })
  const room = query.limit - first.hits.length
  if (room <= 0 || generated.length === 0) return first
  const second = await searchText(tc.ctx, {
    ...query,
    paths: generated,
    limit: room,
  })
  return {
    hits: [...first.hits, ...second.hits],
    truncated: first.truncated || second.truncated,
  }
}

/** Hits grouped by file, each with its enclosing symbol. */
function renderHits(
  tc: ToolContext,
  hits: TextHit[],
  truncated: boolean,
  limit: number,
): string {
  const lines: string[] = []
  for (const [path, fileHits] of groupBy(hits, (hit) => hit.path)) {
    lines.push(
      `${path} (${fileHits.length})${isGenerated(tc, path) ? ' (generated)' : ''}`,
    )
    for (const hit of fileHits) {
      const symbol = tc.ctx.store.symbolAt(path, hit.line)
      const where = symbol ? `  [${symbol.qualifiedName}]` : ''
      lines.push(`  ${hit.line}:${hit.col}${where}  ${hit.text.trim()}`)
    }
  }
  if (truncated)
    lines.push(
      `… stopped at ${limit} hits; narrow with "path" or raise "limit"`,
    )
  return lines.join('\n')
}

async function symbolSearch(tc: ToolContext, args: Input): Promise<ToolOutput> {
  const symbols = filterSymbols(
    tc.resolver.findSymbols(args.query, args.limit + 1),
    args.path,
  )
  if (symbols.length === 0)
    return { text: `No symbols match ${JSON.stringify(args.query)}.` }
  const shown = symbols.slice(0, args.limit)
  return {
    text: [
      ...shown.map((s) => describe(tc, s)),
      ...moreLine(shown.length, symbols.length, 'raise "limit" for more'),
    ].join('\n'),
    files: shown.map((s) => s.filePath),
  }
}

/** Declarations ranked by embedding similarity to a natural-language query. */
async function semanticSymbolSearch(
  tc: ToolContext,
  args: Input,
): Promise<ToolOutput> {
  const result = await semanticSearch(tc.ctx, args.query, args.limit * 3)
  if (!result.ok)
    return {
      text: `Semantic search unavailable: ${result.reason}. Use mode "symbol" or "text".`,
    }
  const hits = filterSymbols(
    result.hits.map((hit) => ({ ...hit, filePath: hit.symbol.filePath })),
    args.path,
  ).slice(0, args.limit)
  if (hits.length === 0)
    return { text: `No declarations close to ${JSON.stringify(args.query)}.` }
  const lines = hits.flatMap(({ symbol, score }) => {
    const doc = docLine(tc, symbol)
    return [
      `${score.toFixed(2)}  ${describe(tc, symbol)}`,
      ...(doc ? [`      ${doc}`] : []),
    ]
  })
  const notes =
    result.embedded < result.total
      ? [
          `Embeddings cover ${result.embedded} of ${result.total} declarations; the rest are still being built.`,
        ]
      : []
  return {
    text: lines.join('\n'),
    files: hits.map((h) => h.symbol.filePath),
    notes,
  }
}

function filterSymbols<T extends { filePath: string }>(
  symbols: T[],
  filter?: string,
): T[] {
  if (!filter) return symbols
  const allowed = new Set(
    filterPaths(
      symbols.map((s) => s.filePath),
      filter,
    ),
  )
  return symbols.filter((s) => allowed.has(s.filePath))
}

/** Identifiers: matching declarations first, then whole-word text hits. */
async function identifierSearch(
  tc: ToolContext,
  args: Input,
): Promise<ToolOutput> {
  const symbols = filterSymbols(
    tc.resolver.findSymbols(args.query, 10),
    args.path,
  )
  const text = await textSearch(tc, { ...args, limit: args.limit }, false, true)
  const symbolPart = symbols.length
    ? ['Declarations:', ...symbols.map((s) => `  ${describe(tc, s)}`), '']
    : []
  return {
    text: [...symbolPart, 'Word matches:', text.text].join('\n'),
    files: [...symbols.map((s) => s.filePath), ...(text.files ?? [])],
  }
}

async function pathSearch(tc: ToolContext, args: Input): Promise<ToolOutput> {
  const files = tc.ctx.store.listFiles()
  const query = args.query.toLowerCase()
  const matches = /[*?{[]/.test(args.query)
    ? filterPaths(
        files.map((f) => f.path),
        args.query,
      )
    : files
        .map((f) => f.path)
        .filter((path) => path.toLowerCase().includes(query))
        .sort(
          (a, b) =>
            pathScore(a, query) - pathScore(b, query) || a.localeCompare(b),
        )
  const scoped = handWrittenFirst(
    tc.ctx.ws.config,
    filterPaths(matches, args.path),
    (p) => p,
  )
  if (scoped.length === 0)
    return { text: `No files match ${JSON.stringify(args.query)}.` }
  const byPath = new Map(files.map((f) => [f.path, f]))
  const shown = scoped.slice(0, args.limit)
  return {
    text: [
      ...shown.map((path) => {
        const file = byPath.get(path)!
        const what =
          file.status === 'skipped'
            ? `skipped: ${file.error}`
            : `${file.language ?? 'text'}, ${file.lineCount} lines`
        return `${path}  (${what}${isGenerated(tc, path) ? ', generated' : ''})`
      }),
      ...moreLine(shown.length, scoped.length, 'add "path" or raise "limit"'),
    ].join('\n'),
  }
}

/** Lower is better: matches in the file name beat matches in directories. */
function pathScore(path: string, query: string): number {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  if (name === query) return 0
  if (name.startsWith(query)) return 1
  if (name.includes(query)) return 2
  return 3
}
