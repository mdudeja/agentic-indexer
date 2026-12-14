import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Workspace } from 'src/config/workspace'
import { isNotFound } from 'src/utils/fs'
import { logDebug } from 'src/utils/logger'
import { configIgnore, GitignoreTree } from './ignoreRules'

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

/** Lists every file the index should cover: git-tracked and untracked-but-not-ignored files (or a `.gitignore`-aware walk outside git), minus config and always-ignored patterns, minus anything that is not a regular file. Sorted by path. */
export async function listWorkspaceFiles(ws: Workspace): Promise<FileEntry[]> {
  const rules = configIgnore(ws)
  const candidates =
    (await gitListFiles(ws.root)) ??
    (await walkFiles(ws.root, new GitignoreTree(ws)))
  const kept = candidates.filter((path) => !rules.ignores(path))
  const entries = await Promise.all(
    kept.map((path) => statWorkspaceFile(ws.root, path)),
  )
  return entries.filter((entry) => entry !== null).sort(byPath)
}

/** Returns the subset of `paths` that the inventory would leave out. In a git repo this asks git, so it agrees with `listWorkspaceFiles` (tracked files are never ignored). */
export async function ignoredPaths(
  ws: Workspace,
  paths: string[],
): Promise<Set<string>> {
  if (paths.length === 0) return new Set()
  const rules = configIgnore(ws)
  const byConfig = paths.filter((path) => rules.ignores(path))
  const rest = paths.filter((path) => !rules.ignores(path))
  const byGit = await gitCheckIgnore(ws.root, rest)
  if (byGit) return new Set([...byConfig, ...byGit])
  const tree = new GitignoreTree(ws)
  return new Set([...byConfig, ...rest.filter((path) => tree.isIgnored(path))])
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

/** Stats a workspace file without following symlinks; returns null for anything that is not an existing regular file. */
export async function statWorkspaceFile(
  root: string,
  path: string,
): Promise<FileEntry | null> {
  try {
    const stats = await lstat(join(root, path))
    if (!stats.isFile()) return null
    return { path, size: stats.size, mtimeMs: stats.mtimeMs }
  } catch (error) {
    if (isNotFound(error)) return null
    if (error instanceof Error && 'code' in error && error.code === 'ENOTDIR')
      return null
    throw error
  }
}

/** Lists tracked and untracked-not-ignored files via git, or returns null when `root` is not inside a git work tree or git is unavailable. Paths are relative to `root`. */
export async function gitListFiles(root: string): Promise<string[] | null> {
  const result = await runGit(root, [
    'ls-files',
    '-co',
    '--exclude-standard',
    '-z',
  ])
  if (!result || result.exitCode !== 0) return null
  return [...new Set(splitNul(result.stdout))]
}

/** Asks git which of `paths` are ignored; returns null outside a git work tree. */
async function gitCheckIgnore(
  root: string,
  paths: string[],
): Promise<string[] | null> {
  if (paths.length === 0) return []
  const result = await runGit(
    root,
    ['check-ignore', '--stdin', '-z'],
    paths.join('\0'),
  )
  if (!result) return null
  // 0: some ignored, 1: none ignored, anything else: not a repo or git failed.
  if (result.exitCode === 1) return []
  if (result.exitCode !== 0) return null
  return splitNul(result.stdout)
}

/** Runs git in `cwd`; returns null when git cannot be started. */
async function runGit(
  cwd: string,
  args: string[],
  stdin?: string,
): Promise<{ stdout: string; exitCode: number } | null> {
  try {
    const proc = Bun.spawn(['git', ...args], {
      cwd,
      stdin: stdin === undefined ? 'ignore' : new TextEncoder().encode(stdin),
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [stdout, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ])
    return { stdout, exitCode }
  } catch (error) {
    logDebug(`git ${args[0]} unavailable`, error)
    return null
  }
}

/** Walks the directory tree, honouring every `.gitignore` on the way down and pruning ignored directories. Paths are relative to `root`. */
export async function walkFiles(
  root: string,
  tree: GitignoreTree,
): Promise<string[]> {
  const files: string[] = []
  await walkDir(root, '', tree, files)
  return files
}

/** Recursively collects non-ignored files under `relDir`. */
async function walkDir(
  root: string,
  relDir: string,
  tree: GitignoreTree,
  out: string[],
): Promise<void> {
  const dirents = await readdir(join(root, relDir), { withFileTypes: true })
  for (const dirent of dirents) {
    const relPath = relDir ? `${relDir}/${dirent.name}` : dirent.name
    if (dirent.isDirectory()) {
      if (tree.isIgnored(`${relPath}/`)) continue
      await walkDir(root, relPath, tree, out)
      continue
    }
    if (!dirent.isFile() || tree.isIgnored(relPath)) continue
    out.push(relPath)
  }
}

function splitNul(text: string): string[] {
  return text.split('\0').filter(Boolean)
}

function byPath(a: FileEntry, b: FileEntry): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
}
