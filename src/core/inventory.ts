import ignore, { type Ignore } from 'ignore'
import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Workspace } from 'src/config/workspace'
import { isNotFound } from 'src/utils/fs'
import { logDebug } from 'src/utils/logger'

/** A regular file in the workspace that the index should cover. */
export type FileEntry = {
  /** Workspace-relative, `/`-separated. */
  path: string
  size: number
  mtimeMs: number
}

/** How a file's content can be used: indexed as text, or skipped. */
export type ContentClass = 'text' | 'binary' | 'too_large'

/** Number of leading bytes inspected when deciding whether a file is binary. */
const BINARY_SNIFF_BYTES = 8000

/** Lists every file the index should cover: git-tracked and untracked-but-not-ignored files (or a `.gitignore`-aware walk outside git), minus config ignore patterns, minus anything that is not a regular file. Sorted by path. */
export async function listWorkspaceFiles(ws: Workspace): Promise<FileEntry[]> {
  const configIgnore = ignore().add(ws.config.ignore_patterns)
  const candidates =
    (await gitListFiles(ws.root)) ?? (await walkFiles(ws.root, configIgnore))
  const kept = candidates.filter((path) => !configIgnore.ignores(path))
  const entries = await Promise.all(
    kept.map((path) => statEntry(ws.root, path)),
  )
  return entries.filter((entry) => entry !== null).sort(byPath)
}

/** Classifies a file's content. Oversized files are rejected without being read. */
export async function classifyFile(
  absPath: string,
  size: number,
  maxBytes: number,
): Promise<ContentClass> {
  if (size > maxBytes) return 'too_large'
  const head = await Bun.file(absPath).slice(0, BINARY_SNIFF_BYTES).bytes()
  return isBinary(head) ? 'binary' : 'text'
}

/** Returns true when the bytes contain a NUL within the sniff window, the same heuristic git uses. */
export function isBinary(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, BINARY_SNIFF_BYTES)
  for (let i = 0; i < end; i++) {
    if (bytes[i] === 0) return true
  }
  return false
}

/** Lists tracked and untracked-not-ignored files via git, or returns null when `root` is not inside a git work tree or git is unavailable. Paths are relative to `root`. */
export async function gitListFiles(root: string): Promise<string[] | null> {
  try {
    const proc = Bun.spawn(
      ['git', 'ls-files', '-co', '--exclude-standard', '-z'],
      {
        cwd: root,
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    const [stdout, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ])
    if (exitCode !== 0) return null
    return [...new Set(stdout.split('\0').filter(Boolean))]
  } catch (error) {
    logDebug(
      'git ls-files unavailable, falling back to a directory walk',
      error,
    )
    return null
  }
}

/** Walks the directory tree, honouring every `.gitignore` on the way down and pruning ignored directories. Paths are relative to `root`. */
export async function walkFiles(
  root: string,
  configIgnore: Ignore,
): Promise<string[]> {
  const files: string[] = []
  await walkDir(root, '', [{ base: '', rules: configIgnore }], files)
  return files
}

type IgnoreScope = { base: string; rules: Ignore }

/** Recursively collects files under `relDir`, adding the directory's own `.gitignore` to the scopes. */
async function walkDir(
  root: string,
  relDir: string,
  scopes: IgnoreScope[],
  out: string[],
): Promise<void> {
  const absDir = join(root, relDir)
  const dirents = await readdir(absDir, { withFileTypes: true })
  const localRules = await readGitignore(absDir)
  const activeScopes = localRules
    ? [...scopes, { base: relDir, rules: localRules }]
    : scopes

  for (const dirent of dirents) {
    if (dirent.name === '.git') continue
    const relPath = relDir ? `${relDir}/${dirent.name}` : dirent.name
    if (dirent.isDirectory()) {
      if (isIgnored(activeScopes, `${relPath}/`)) continue
      await walkDir(root, relPath, activeScopes, out)
      continue
    }
    if (!dirent.isFile()) continue
    if (isIgnored(activeScopes, relPath)) continue
    out.push(relPath)
  }
}

/** Loads the `.gitignore` of a directory, if any. */
async function readGitignore(absDir: string): Promise<Ignore | null> {
  const file = Bun.file(join(absDir, '.gitignore'))
  if (!(await file.exists())) return null
  return ignore().add(await file.text())
}

/** Applies each scope's rules to the path relative to that scope's directory. */
function isIgnored(scopes: IgnoreScope[], relPath: string): boolean {
  return scopes.some(({ base, rules }) => {
    if (!base) return rules.ignores(relPath)
    if (!relPath.startsWith(`${base}/`)) return false
    return rules.ignores(relPath.slice(base.length + 1))
  })
}

/** Stats a candidate without following symlinks; returns null for anything that is not an existing regular file. */
async function statEntry(
  root: string,
  path: string,
): Promise<FileEntry | null> {
  try {
    const stats = await lstat(join(root, path))
    if (!stats.isFile()) return null
    return { path, size: stats.size, mtimeMs: stats.mtimeMs }
  } catch (error) {
    if (isNotFound(error)) return null
    throw error
  }
}

function byPath(a: FileEntry, b: FileEntry): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
}
