import { posix } from 'node:path'
import { z } from 'zod'
import { handleOf } from 'src/core/resolve'
import {
  isEntryPointPath,
  isGeneratedPath,
  isTestPath,
} from 'src/core/pathClasses'
import type { SymbolRow } from 'src/store/schema'
import { searchText, type TextHit } from 'src/core/textSearch'
import { loc, moreLine } from './format'
import { filterPaths } from './search'
import { defineTool, type ToolContext, type ToolOutput } from './tool'

const input = {
  mode: z
    .enum(['dead', 'coupling', 'hotspots'])
    .default('dead')
    .describe(
      'dead: declarations nothing uses. coupling: file and directory dependencies, cycles. hotspots: files that change most, weighted by size',
    ),
  path: z
    .string()
    .optional()
    .describe('Only analyse files matching this glob or path prefix'),
  limit: z
    .number()
    .int()
    .positive()
    .max(500)
    .default(30)
    .describe('Maximum entries per list'),
  depth: z
    .number()
    .int()
    .positive()
    .max(8)
    .default(3)
    .describe('coupling: directory depth used to group files'),
  since: z
    .string()
    .default('1 year ago')
    .describe('hotspots: git history window, e.g. "6 months ago"'),
}

type Input = z.infer<z.ZodObject<typeof input>>

export const analyzeTool = defineTool({
  name: 'analyze',
  title: 'Analyse code health',
  description:
    'Code health from the index: dead (declarations with no linked users, by confidence), coupling (most depended-on files, directory dependencies and cycles), hotspots (files changed most in git history, weighted by size and importers). Use for clean-ups, refactor planning and finding risky code.',
  input,
  freshness: () => 'repo',
  run: (tc, args) => {
    if (args.mode === 'coupling') return coupling(tc, args)
    if (args.mode === 'hotspots') return hotspots(tc, args)
    return deadCode(tc, args)
  },
})

// ---------------------------------------------------------------------------------------------
// Dead code
// ---------------------------------------------------------------------------------------------

/** Names called by a runtime or framework rather than by code in the repository. */
const CONVENTIONAL_NAMES = new Set(['main', 'init', '__init__', 'default'])
const MEMBER_KINDS = new Set(['field', 'property', 'member'])

type DeadGroups = {
  unexported: SymbolRow[]
  exported: SymbolRow[]
  nameOnly: { symbol: SymbolRow; count: number }[]
  mentioned: { symbol: SymbolRow; first: string; count: number }[]
}

async function deadCode(tc: ToolContext, args: Input): Promise<ToolOutput> {
  const { config } = tc.ctx.ws
  const symbols = inScope(tc, args.path).flatMap((path) =>
    tc.ctx.store
      .symbolsInFile(path)
      .filter(
        (s) =>
          !s.parent &&
          !MEMBER_KINDS.has(s.kind) &&
          !CONVENTIONAL_NAMES.has(s.name) &&
          !s.name.startsWith('_') &&
          !(s.exported && isEntryPointPath(config, s.filePath)),
      ),
  )
  const groups: DeadGroups = {
    unexported: [],
    exported: [],
    nameOnly: [],
    mentioned: [],
  }
  for (const symbol of symbols) {
    const { usages, importers } = await tc.resolver.usagesOf(symbol)
    const outside = usages.filter((u) => !isInside(u.ref, symbol))
    if (importers.length || outside.some((u) => u.class !== 'name-only'))
      continue
    if (outside.length) {
      groups.nameOnly.push({ symbol, count: outside.length })
      continue
    }
    const mentions = await mentionsElsewhere(tc, symbol)
    if (mentions.length)
      groups.mentioned.push({
        symbol,
        first: loc(mentions[0]!.path, mentions[0]!.line),
        count: mentions.length,
      })
    else if (symbol.exported) groups.exported.push(symbol)
    else groups.unexported.push(symbol)
  }
  const lines = [
    `Checked ${symbols.length} top-level declarations (test, generated and entry-point exports excluded).`,
    'Names starting with `_` are treated as deliberately unused. The index cannot see dynamic imports, reflection, framework conventions (routes, DI), whole-module uses (`import * as schema` passed on as a value) or consumers outside this repository: run `references` on a handle, which also lists text mentions, before deleting.',
  ]
  const section = (title: string, items: string[]) => {
    if (items.length === 0) return
    lines.push('', `${title}: ${items.length}`)
    lines.push(...items.slice(0, args.limit).map((item) => `  ${item}`))
    lines.push(
      ...moreLine(
        Math.min(items.length, args.limit),
        items.length,
        'raise "limit" or narrow "path"',
      ).map((l) => `  ${l}`),
    )
  }
  const show = (s: SymbolRow) =>
    `${s.kind} ${handleOf(s)}  ${s.filePath}:${s.nameLine}`
  section('Not exported and never used', groups.unexported.map(show))
  section(
    'Exported, but nothing in this repository imports or uses it',
    groups.exported.map(show),
  )
  section(
    'No linked users, but the name appears elsewhere as text (a use the index cannot link, a comment or a string)',
    groups.mentioned.map(
      ({ symbol, first, count }) =>
        `${show(symbol)}  (${count} mentions, first ${first})`,
    ),
  )
  section(
    'Only same-name references, none linked (may be used through a path the index cannot follow)',
    groups.nameOnly.map(
      ({ symbol, count }) => `${show(symbol)}  (${count} same-name)`,
    ),
  )
  if (
    groups.unexported.length +
      groups.exported.length +
      groups.nameOnly.length ===
    0
  )
    lines.push('', 'Every checked declaration has a linked user.')
  return { text: lines.join('\n') }
}

/**
 * Whole-word mentions of the symbol's name in other files. Same-file uses of a name the file
 * declares are already refs, so a same-file text match is a comment, a string or an export
 * list, and does not count.
 */
async function mentionsElsewhere(
  tc: ToolContext,
  symbol: SymbolRow,
): Promise<TextHit[]> {
  const { hits } = await searchText(tc.ctx, {
    pattern: symbol.name,
    word: true,
    caseSensitive: true,
    limit: 50,
  })
  return hits.filter((hit) => hit.path !== symbol.filePath)
}

/** True when a reference sits inside the symbol's own declaration (recursion, self-reference). */
function isInside(
  ref: { filePath: string; enclosingSymbol: string | null },
  symbol: SymbolRow,
): boolean {
  if (ref.filePath !== symbol.filePath || !ref.enclosingSymbol) return false
  return (
    ref.enclosingSymbol === symbol.qualifiedName ||
    ref.enclosingSymbol.startsWith(`${symbol.qualifiedName}.`)
  )
}

/** Indexed, hand-written, non-test files matching the path filter. */
function inScope(tc: ToolContext, filter?: string): string[] {
  const { config } = tc.ctx.ws
  const paths = tc.ctx.store
    .listFiles()
    .filter((f) => f.status === 'indexed')
    .map((f) => f.path)
    .filter((p) => !isTestPath(config, p) && !isGeneratedPath(config, p))
  return filterPaths(paths, filter)
}

// ---------------------------------------------------------------------------------------------
// Coupling
// ---------------------------------------------------------------------------------------------

type Target = { path: string; directory: boolean }

/** Internal dependency edges (importing file → imported file or package directory), resolved now. */
function dependencyEdges(tc: ToolContext): Map<string, Map<string, Target>> {
  const edges = new Map<string, Map<string, Target>>()
  for (const row of tc.ctx.store.importSources()) {
    const resolved = tc.resolver.resolveImport(row.filePath, row.sourceModule)
    if (resolved.kind !== 'file' && resolved.kind !== 'directory') continue
    if (resolved.path === row.filePath) continue
    const targets = edges.get(row.filePath) ?? new Map<string, Target>()
    targets.set(resolved.path, {
      path: resolved.path,
      directory: resolved.kind === 'directory',
    })
    edges.set(row.filePath, targets)
  }
  return edges
}

async function coupling(tc: ToolContext, args: Input): Promise<ToolOutput> {
  const scope = new Set(inScope(tc, args.path))
  const edges = dependencyEdges(tc)
  const fanIn = new Map<string, number>()
  const fanOut: [string, number][] = []
  const dirEdges = new Map<string, number>()
  for (const [from, targets] of edges) {
    if (!scope.has(from)) continue
    fanOut.push([from, targets.size])
    for (const to of targets.values()) {
      fanIn.set(to.path, (fanIn.get(to.path) ?? 0) + 1)
      const a = group(from, args.depth, false)
      const b = group(to.path, args.depth, to.directory)
      if (a !== b)
        dirEdges.set(`${a}\0${b}`, (dirEdges.get(`${a}\0${b}`) ?? 0) + 1)
    }
  }
  const top = (entries: [string, number][]) =>
    entries
      .sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))
      .slice(0, args.limit)
  const lines = [
    `Dependencies between ${scope.size} files, from imports that resolve inside the workspace.`,
    '',
    'Most depended on (files importing it):',
    ...top([...fanIn.entries()]).map(
      ([path, n]) => `  ${String(n).padStart(4)}  ${path}`,
    ),
    '',
    'Most dependencies (workspace files and packages it imports):',
    ...top(fanOut).map(([path, n]) => `  ${String(n).padStart(4)}  ${path}`),
    '',
    `Directory dependencies (depth ${args.depth}, number of file imports):`,
    ...top([...dirEdges.entries()]).map(([key, n]) => {
      const [a, b] = key.split('\0')
      return `  ${String(n).padStart(4)}  ${a} → ${b}`
    }),
  ]
  const cycles = [...dirEdges.entries()]
    .map(([key, n]) => {
      const [a, b] = key.split('\0') as [string, string]
      const back = dirEdges.get(`${b}\0${a}`)
      return a < b && back
        ? `  ${a} ⇄ ${b}  (${a} imports ${b} ${n}×, ${b} imports ${a} ${back}×)`
        : null
    })
    .filter((line): line is string => line !== null)
  lines.push(
    '',
    `Directory cycles (each imports the other): ${cycles.length}`,
    ...cycles.slice(0, args.limit),
  )
  return { text: lines.join('\n') }
}

/** The first `depth` directory segments of a path (a package directory is its own group). */
function group(path: string, depth: number, isDirectory: boolean): string {
  const dir = isDirectory ? path : posix.dirname(path)
  if (dir === '.') return '.'
  return dir.split('/').slice(0, depth).join('/')
}

// ---------------------------------------------------------------------------------------------
// Hotspots
// ---------------------------------------------------------------------------------------------

async function hotspots(tc: ToolContext, args: Input): Promise<ToolOutput> {
  const churn = await gitChurn(tc.ctx.ws.root, args.since)
  if (!churn)
    return {
      text: 'Hotspots need git history; this workspace is not a git repository (or git failed).',
    }
  const files = new Map(tc.ctx.store.listFiles().map((f) => [f.path, f]))
  const scope = new Set(inScope(tc, args.path))
  const rows = [...churn.entries()]
    .filter(([path]) => scope.has(path))
    .map(([path, commits]) => {
      const lines = files.get(path)!.lineCount
      return { path, commits, lines, score: commits * Math.sqrt(lines) }
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, args.limit)
  if (rows.length === 0)
    return { text: `No indexed files changed since ${args.since}.` }
  const header = '  commits   lines  importers  file'
  return {
    text: [
      `Files changed most since ${args.since}, weighted by size (commits × √lines). Large, often-changed, widely imported files are where changes are riskiest.`,
      '',
      header,
      ...rows.map(
        (r) =>
          `  ${String(r.commits).padStart(7)}  ${String(r.lines).padStart(6)}  ${String(importingFiles(tc, r.path)).padStart(9)}  ${r.path}`,
      ),
    ].join('\n'),
    files: rows.map((r) => r.path),
  }
}

/** Number of distinct files importing `path`. */
function importingFiles(tc: ToolContext, path: string): number {
  return new Set(tc.resolver.importersOfFile(path).map((row) => row.filePath))
    .size
}

/** Commits per path within the window, or null outside git. */
export async function gitChurn(
  root: string,
  since: string,
): Promise<Map<string, number> | null> {
  const proc = Bun.spawn(
    [
      'git',
      'log',
      `--since=${since}`,
      '--no-renames',
      '--name-only',
      '--format=%x00',
    ],
    { cwd: root, stdout: 'pipe', stderr: 'ignore' },
  )
  const output = await new Response(proc.stdout).text()
  if ((await proc.exited) !== 0) return null
  const counts = new Map<string, number>()
  for (const commit of output.split('\0')) {
    for (const path of new Set(commit.split('\n').filter(Boolean)))
      counts.set(path, (counts.get(path) ?? 0) + 1)
  }
  return counts
}
