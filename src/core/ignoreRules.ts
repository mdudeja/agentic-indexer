import ignore, { type Ignore } from 'ignore'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Workspace } from 'src/config/workspace'
import { isNotFound } from 'src/utils/fs'
import { isInsideRoot, toPosix } from 'src/utils/paths'

/** Patterns excluded in every workspace, whatever the config says: git internals and the indexer's own data directory (its writes would otherwise feed the watcher). */
export function alwaysIgnoredPatterns(ws: Workspace): string[] {
  if (!isInsideRoot(ws.root, ws.dataDir)) return ['.git/']
  return ['.git/', `/${toPosix(relative(ws.root, ws.dataDir))}/`]
}

/** Config ignore patterns plus the always-ignored ones, as one matcher. */
export function configIgnore(ws: Workspace): Ignore {
  return ignore().add(alwaysIgnoredPatterns(ws)).add(ws.config.ignore_patterns)
}

/**
 * Gitignore semantics for a directory tree: every directory's `.gitignore` applies to paths
 * below it, a deeper file overrides a shallower one, and config patterns apply at the root.
 * `.gitignore` files are read lazily and cached; call `invalidate` when one changes.
 */
export class GitignoreTree {
  private readonly rootRules: Ignore
  private readonly cache = new Map<string, Ignore | null>()

  constructor(
    private readonly ws: Workspace,
    private readonly useGitignoreFiles = true,
  ) {
    this.rootRules = configIgnore(ws)
  }

  /** Returns true when a workspace-relative path is ignored. Directories may be passed with a trailing `/`. */
  isIgnored(relPath: string): boolean {
    if (this.rootRules.ignores(relPath)) return true
    if (!this.useGitignoreFiles) return false
    let ignored = false
    for (const dir of ancestorDirs(relPath)) {
      const rules = this.rulesFor(dir)
      if (!rules) continue
      const result = rules.test(dir ? relPath.slice(dir.length + 1) : relPath)
      if (result.ignored) ignored = true
      else if (result.unignored) ignored = false
    }
    return ignored
  }

  /** Forgets the cached `.gitignore` of a directory. */
  invalidate(dir: string): void {
    this.cache.delete(dir)
  }

  private rulesFor(dir: string): Ignore | null {
    if (this.cache.has(dir)) return this.cache.get(dir)!
    const rules = readGitignore(join(this.ws.root, dir, '.gitignore'))
    this.cache.set(dir, rules)
    return rules
  }
}

/** Directories from the root down to the path's parent: `a/b/c.ts` → `['', 'a', 'a/b']`. */
export function ancestorDirs(relPath: string): string[] {
  const parts = relPath.replace(/\/$/, '').split('/')
  const dirs = ['']
  for (let i = 1; i < parts.length; i++) dirs.push(parts.slice(0, i).join('/'))
  return dirs
}

/** Reads a `.gitignore` file, returning null when there is none. */
function readGitignore(path: string): Ignore | null {
  try {
    return ignore().add(readFileSync(path, 'utf8'))
  } catch (error) {
    if (isNotFound(error) || hasCode(error, 'ENOTDIR')) return null
    throw error
  }
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}
