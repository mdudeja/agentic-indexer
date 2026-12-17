import { z } from 'zod'
import {
  directoryRole,
  isEntryPointPath,
  isGeneratedPath,
} from 'src/core/pathClasses'
import { handleOf } from 'src/core/resolve'
import type { FileRow } from 'src/store/schema'
import { filterPaths } from './search'
import { mapDiagram } from './mapDiagram'
import { defineTool, type ToolContext, type ToolOutput } from './tool'

const input = {
  path: z
    .array(z.string())
    .optional()
    .describe(
      'Only map these directories (paths or globs); several are combined',
    ),
  format: z
    .enum(['text', 'mermaid', 'dot', 'json'])
    .default('text')
    .describe(
      'text: the overview. mermaid: a diagram of how directories (or files) depend on each other through imports, for sharing. dot: the same graph for Graphviz (`| dot -Tsvg`), for large scopes. json: the graph, untruncated',
    ),
  depth: z
    .number()
    .int()
    .min(1)
    .max(4)
    .default(2)
    .describe(
      'Directory levels below each path: listed (text), or where directories are grouped (diagrams)',
    ),
  grain: z
    .enum(['auto', 'directory', 'file'])
    .default('auto')
    .describe(
      'Diagrams: one node per directory or per file; auto draws files when the scope has at most 30 code files',
    ),
  top: z
    .number()
    .int()
    .positive()
    .max(100)
    .default(15)
    .describe('How many most-used symbols to list (text)'),
  limit: z
    .number()
    .int()
    .positive()
    .max(2000)
    .optional()
    .describe('Diagrams: maximum nodes drawn; default 40, or 500 for dot'),
  min_imports: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Diagrams: only draw links with at least this many imports. By default the weakest links are left out when there are more than 3 per node; links between directories that import each other are always drawn',
    ),
}

type Input = z.infer<z.ZodObject<typeof input>>

export const mapTool = defineTool({
  name: 'map',
  title: 'Map the codebase',
  nudge:
    'orientation in an unfamiliar codebase or directory: languages, directories and their roles, entry points, most-used symbols; format "mermaid" or "dot" draws how directories depend on each other. Instead of ls, find or tree.',
  description:
    'Orientation for an unfamiliar codebase or one or more directories: per-language coverage, directories with their size, languages and likely role, entry points, and the most-referenced exported symbols. format "mermaid" or "dot" draws how the directories (or, for small scopes, the files) depend on each other through imports, with their neighbours outside the scope and directories that import each other marked. Start here, then use outline and read.',
  input,
  positional: 'path',
  freshness: () => 'repo',
  run: async (tc, args) =>
    args.format === 'text'
      ? overview(tc, args)
      : mapDiagram(tc, { ...args, format: args.format }),
})

/** The text overview: languages, directories, entry points, most-used symbols. */
function overview(tc: ToolContext, args: Input): ToolOutput {
  const files = tc.ctx.store.listFiles()
  const paths = files.map((f) => f.path)
  const scopes = args.path?.length ? args.path : [undefined]
  const scoped = new Set(scopes.flatMap((scope) => filterPaths(paths, scope)))
  const inScope = files.filter((f) => scoped.has(f.path))
  const named = args.path?.length ? args.path.join(', ') : null
  if (inScope.length === 0) return { text: `No indexed files under ${named}.` }
  const directories = scopes.flatMap((scope) => {
    const own = new Set(filterPaths(paths, scope))
    const lines = directoryLines(
      tc,
      inScope.filter((f) => own.has(f.path)),
      args.depth,
      scope,
    )
    // Several paths: one headed section each.
    if (scopes.length === 1) return lines
    return [`  ${scope}:`, ...lines.map((line) => `  ${line}`)]
  })
  return {
    text: [
      `${inScope.length} files${named ? ` under ${named}` : ''}`,
      '',
      'Languages:',
      ...languageLines(inScope),
      '',
      'Directories:',
      ...directories,
      '',
      'Entry points:',
      ...entryPointLines(tc, inScope),
      '',
      `Most referenced exported symbols (references to the name from the same language; generated code last):`,
      ...topSymbolLines(tc, scoped, args.top),
    ].join('\n'),
  }
}

function languageLines(files: FileRow[]): string[] {
  const byLanguage = new Map<string, Map<string, number>>()
  for (const file of files) {
    const language =
      file.language ??
      (file.status === 'skipped' ? `(skipped: ${file.error})` : '(text only)')
    const counts = byLanguage.get(language) ?? new Map<string, number>()
    counts.set(file.status, (counts.get(file.status) ?? 0) + 1)
    byLanguage.set(language, counts)
  }
  return [...byLanguage.entries()]
    .map(([language, counts]) => ({
      language,
      counts,
      total: [...counts.values()].reduce((a, b) => a + b, 0),
    }))
    .sort((a, b) => b.total - a.total)
    .map(({ language, counts, total }) => {
      const problems = ['parse_error']
        .filter((s) => counts.get(s))
        .map((s) => `, ${counts.get(s)} ${s}`)
        .join('')
      return `  ${language}: ${total}${problems}`
    })
}

/** Directories up to `depth` below the scope root, with size, languages and a role guess. */
function directoryLines(
  tc: ToolContext,
  files: FileRow[],
  depth: number,
  base?: string,
): string[] {
  const prefix = base ? base.replace(/\/$/, '').split('/').length : 0
  const dirs = new Map<string, FileRow[]>()
  for (const file of files) {
    const parts = file.path.split('/').slice(0, -1)
    for (
      let level = prefix + 1;
      level <= Math.min(parts.length, prefix + depth);
      level++
    ) {
      const dir = parts.slice(0, level).join('/')
      const list = dirs.get(dir) ?? []
      list.push(file)
      dirs.set(dir, list)
    }
  }
  if (dirs.size === 0) return ['  (all files are at the top level)']
  const symbolsPerFile = new Map<string, number>()
  for (const s of tc.ctx.store.allSymbols())
    symbolsPerFile.set(s.filePath, (symbolsPerFile.get(s.filePath) ?? 0) + 1)
  return [...dirs.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dir, dirFiles]) => {
      const level = dir.split('/').length - prefix
      const languages = topLanguages(dirFiles)
      const symbols = dirFiles.reduce(
        (n, f) => n + (symbolsPerFile.get(f.path) ?? 0),
        0,
      )
      const role = directoryRole(
        tc.ctx.ws.config,
        dir,
        dirFiles.map((f) => f.path),
      )
      return `${'  '.repeat(level)}${dir}/  ${dirFiles.length} files, ${symbols} symbols${languages}${role ? `  [${role}]` : ''}`
    })
}

function topLanguages(files: FileRow[]): string {
  const counts = new Map<string, number>()
  for (const f of files)
    if (f.language) counts.set(f.language, (counts.get(f.language) ?? 0) + 1)
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
  return top.length ? `, ${top.map(([l]) => l).join('/')}` : ''
}

function entryPointLines(tc: ToolContext, files: FileRow[]): string[] {
  const entries = files
    .filter((f) => f.language && isEntryPointPath(tc.ctx.ws.config, f.path))
    .map((f) => f.path)
    .sort(
      (a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b),
    )
  if (entries.length === 0) return ['  (none matched entry_point_patterns)']
  return entries
    .slice(0, 15)
    .map((p) => `  ${p}`)
    .concat(entries.length > 15 ? [`  … ${entries.length - 15} more`] : [])
}

/** Languages whose files reference each other's symbols (JS/TS family). */
const FAMILY: Record<string, string> = {
  javascript: 'ecma',
  jsx: 'ecma',
  typescript: 'ecma',
  tsx: 'ecma',
}
const family = (language: string | null) =>
  language ? (FAMILY[language] ?? language) : ''

/** Exported top-level symbols ranked by references to their name from files of the same language family. */
function topSymbolLines(
  tc: ToolContext,
  scoped: Set<string>,
  top: number,
): string[] {
  const counts = new Map<string, number>()
  for (const {
    name,
    language,
    n,
  } of tc.ctx.store.refCountsByNameAndLanguage()) {
    const key = `${family(language)}\0${name}`
    counts.set(key, (counts.get(key) ?? 0) + n)
  }
  const languageOf = new Map(
    tc.ctx.store.listFiles().map((f) => [f.path, f.language]),
  )
  const ranked = tc.ctx.store
    .allSymbols()
    .filter((s) => s.exported && !s.parent && scoped.has(s.filePath))
    .map((s) => ({
      s,
      n:
        counts.get(
          `${family(languageOf.get(s.filePath) ?? null)}\0${s.name}`,
        ) ?? 0,
    }))
    .filter(({ n }) => n > 0)
    .sort(
      (a, b) =>
        Number(isGeneratedPath(tc.ctx.ws.config, a.s.filePath)) -
          Number(isGeneratedPath(tc.ctx.ws.config, b.s.filePath)) || b.n - a.n,
    )
    .slice(0, top)
  if (ranked.length === 0) return ['  (none)']
  return ranked.map(({ s, n }) => {
    const generated = isGeneratedPath(tc.ctx.ws.config, s.filePath)
      ? ' (generated)'
      : ''
    return `  ${String(n).padStart(5)}  ${s.kind} ${handleOf(s)}${generated}`
  })
}
