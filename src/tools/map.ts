import { z } from 'zod'
import {
  isEntryPointPath,
  isGeneratedPath,
  isTestPath,
} from 'src/core/pathClasses'
import { handleOf } from 'src/core/resolve'
import type { FileRow } from 'src/store/schema'
import { filterPaths } from './search'
import { defineTool, type ToolContext } from './tool'

const input = {
  path: z.string().optional().describe('Only map this directory'),
  depth: z
    .number()
    .int()
    .min(1)
    .max(4)
    .default(2)
    .describe('Directory levels to list'),
  top: z
    .number()
    .int()
    .positive()
    .max(100)
    .default(15)
    .describe('How many most-used symbols to list'),
}

export const mapTool = defineTool({
  name: 'map',
  title: 'Map the codebase',
  nudge:
    'orientation in an unfamiliar codebase or directory: languages, directories and their roles, entry points, most-used symbols. Instead of ls, find or tree.',
  description:
    'Orientation for an unfamiliar codebase or directory: per-language coverage, directories with their size, languages and likely role, entry points, and the most-referenced exported symbols. Start here, then use outline and read.',
  input,
  freshness: () => 'repo',
  run: async (tc, args) => {
    const files = tc.ctx.store.listFiles()
    const scoped = new Set(
      filterPaths(
        files.map((f) => f.path),
        args.path,
      ),
    )
    const inScope = files.filter((f) => scoped.has(f.path))
    if (inScope.length === 0)
      return { text: `No indexed files under ${JSON.stringify(args.path)}.` }
    return {
      text: [
        `${inScope.length} files${args.path ? ` under ${args.path}` : ''}`,
        '',
        'Languages:',
        ...languageLines(inScope),
        '',
        'Directories:',
        ...directoryLines(tc, inScope, args.depth, args.path),
        '',
        'Entry points:',
        ...entryPointLines(tc, inScope),
        '',
        `Most referenced exported symbols (references to the name from the same language; generated code last):`,
        ...topSymbolLines(tc, scoped, args.top),
      ].join('\n'),
    }
  },
})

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
      const role = roleOf(tc, dir, dirFiles)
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

const ROLE_NAMES: [RegExp, string][] = [
  [/(^|\/)(__tests__|tests?|spec|e2e)$/, 'tests'],
  [/(^|\/)(docs?|documentation)$/, 'docs'],
  [/(^|\/)(scripts?|tools|bin)$/, 'scripts'],
  [/(^|\/)(generated|gen|__generated__)$/, 'generated'],
  [/(^|\/)(migrations?)$/, 'migrations'],
  [/(^|\/)(components?|ui|views?|pages?|screens?)$/, 'UI'],
  [/(^|\/)(api|routes?|handlers?|controllers?|httpapi)$/, 'API'],
  [/(^|\/)(models?|schemas?|types|entities)$/, 'data model'],
  [/(^|\/)(utils?|lib|helpers?|common|shared)$/, 'shared code'],
  [/(^|\/)(config|configs|settings)$/, 'config'],
  [/(^|\/)(cmd)$/, 'entry points'],
]

/** A role guess from the directory name, or from its files being mostly tests. */
function roleOf(tc: ToolContext, dir: string, files: FileRow[]): string | null {
  for (const [pattern, role] of ROLE_NAMES) if (pattern.test(dir)) return role
  const testFiles = files.filter((f) =>
    isTestPath(tc.ctx.ws.config, f.path),
  ).length
  return testFiles > files.length / 2 ? 'mostly tests' : null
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
