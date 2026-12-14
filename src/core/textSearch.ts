import { join } from 'node:path'
import type { IndexContext } from './context'
import { mapLimit } from 'src/utils/async'

export type TextQuery = {
  pattern: string
  /** Treat `pattern` as a regular expression (ripgrep / JS syntax). Default: literal. */
  regex?: boolean
  /** Match whole identifiers only. */
  word?: boolean
  caseSensitive?: boolean
  /** Restrict to these workspace paths; default: every text file in the index. */
  paths?: string[]
  /** Stop after this many hits. */
  limit: number
}

export type TextHit = { path: string; line: number; col: number; text: string }

export type TextResult = { hits: TextHit[]; truncated: boolean }

const MAX_LINE = 300
const RG_CHUNK = 500

let ripgrep: string | null | undefined

/** Path of `rg`, or null when it is not installed. */
function ripgrepPath(): string | null {
  if (ripgrep === undefined) ripgrep = Bun.which('rg')
  return ripgrep
}

/**
 * Searches file contents on disk (never the index), over exactly the files the inventory
 * covers. Uses ripgrep when installed, otherwise an in-process scan. Hits are ordered by path
 * then line.
 */
export async function searchText(
  ctx: IndexContext,
  query: TextQuery,
): Promise<TextResult> {
  const paths = query.paths ?? searchablePaths(ctx)
  const hits = ripgrepPath()
    ? await searchWithRipgrep(ctx.ws.root, paths, query)
    : await searchInProcess(ctx.ws.root, paths, query)
  hits.sort((a, b) =>
    a.path === b.path
      ? a.line - b.line || a.col - b.col
      : a.path < b.path
        ? -1
        : 1,
  )
  return {
    hits: hits.slice(0, query.limit),
    truncated: hits.length > query.limit,
  }
}

/** Every indexed file whose content is text. */
export function searchablePaths(ctx: IndexContext): string[] {
  return ctx.store
    .listFiles()
    .filter((file) => file.status !== 'skipped')
    .map((file) => file.path)
}

/** The JS RegExp equivalent of a query (used in-process and to locate columns). */
export function toRegExp(
  query: Pick<TextQuery, 'pattern' | 'regex' | 'word' | 'caseSensitive'>,
): RegExp {
  const source = query.regex ? query.pattern : escapeRegExp(query.pattern)
  const bounded = query.word ? `(?<![\\w$])(?:${source})(?![\\w$])` : source
  return new RegExp(bounded, query.caseSensitive ? 'g' : 'gi')
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function clip(text: string): string {
  const trimmed = text.replace(/\s+$/, '')
  return trimmed.length > MAX_LINE ? `${trimmed.slice(0, MAX_LINE)}…` : trimmed
}

async function searchWithRipgrep(
  root: string,
  paths: string[],
  query: TextQuery,
): Promise<TextHit[]> {
  const hits: TextHit[] = []
  const args = [
    '--json',
    '--no-config',
    '--no-ignore',
    '--hidden',
    '--max-count',
    String(query.limit + 1),
    ...(query.regex ? [] : ['--fixed-strings']),
    ...(query.word ? ['--word-regexp'] : []),
    ...(query.caseSensitive ? ['--case-sensitive'] : ['--ignore-case']),
    '--regexp',
    query.pattern,
    '--',
  ]
  for (
    let i = 0;
    i < paths.length && hits.length <= query.limit;
    i += RG_CHUNK
  ) {
    const proc = Bun.spawn(
      [ripgrepPath()!, ...args, ...paths.slice(i, i + RG_CHUNK)],
      {
        cwd: root,
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    const [stdout, exitCode, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
      new Response(proc.stderr).text(),
    ])
    // 0: matches, 1: no matches, 2: error (e.g. invalid regex, or a file vanished)
    if (exitCode === 2 && !stdout)
      throw new Error(`ripgrep failed: ${stderr.trim()}`)
    hits.push(...parseRipgrepJson(stdout))
  }
  return hits
}

type RipgrepMatch = {
  type: string
  data: {
    path: { text?: string }
    lines: { text?: string }
    line_number: number
    submatches: { start: number }[]
  }
}

/** Turns `rg --json` output into hits; columns are converted from UTF-8 bytes to characters. */
export function parseRipgrepJson(output: string): TextHit[] {
  const hits: TextHit[] = []
  for (const line of output.split('\n')) {
    if (!line.startsWith('{"type":"match"')) continue
    const event = JSON.parse(line) as RipgrepMatch
    const text = event.data.lines.text ?? ''
    const path = event.data.path.text
    if (!path) continue
    const byteStart = event.data.submatches[0]?.start ?? 0
    const col =
      new TextDecoder().decode(
        new TextEncoder().encode(text).slice(0, byteStart),
      ).length + 1
    hits.push({ path, line: event.data.line_number, col, text: clip(text) })
  }
  return hits
}

async function searchInProcess(
  root: string,
  paths: string[],
  query: TextQuery,
): Promise<TextHit[]> {
  const regex = toRegExp(query)
  const perFile = await mapLimit(paths, 32, async (path) => {
    const hits: TextHit[] = []
    const text = await Bun.file(join(root, path))
      .text()
      .catch(() => '')
    text.split('\n').forEach((line, index) => {
      if (hits.length > query.limit) return
      regex.lastIndex = 0
      const match = regex.exec(line)
      if (match)
        hits.push({
          path,
          line: index + 1,
          col: match.index + 1,
          text: clip(line),
        })
    })
    return hits
  })
  return perFile.flat()
}

/** For tests: force the in-process implementation (null) or re-detect ripgrep (undefined). */
export function setRipgrepPathForTests(path: string | null | undefined): void {
  ripgrep = path
}
