import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, relative, resolve, sep } from 'node:path'

/** Expands a leading `~/` to the user's home directory. */
export function expandHome(inputPath: string): string {
  if (inputPath === '~') return homedir()
  if (!inputPath.startsWith('~/')) return inputPath
  return resolve(homedir(), inputPath.slice(2))
}

/** Returns the canonical absolute path of a workspace root, following symlinks. */
export function resolveRoot(inputPath: string): string {
  return realpathSync(resolve(expandHome(inputPath)))
}

/** Converts a native relative path to the `/`-separated form used in the index and in tool output. */
export function toPosix(path: string): string {
  if (sep === '/') return path
  return path.split(sep).join('/')
}

/** Returns true when `absPath` is `root` itself or lies inside it. */
export function isInsideRoot(root: string, absPath: string): boolean {
  const rel = relative(root, absPath)
  return !rel.startsWith('..') && !isAbsolute(rel)
}

/** Converts an absolute path inside the workspace to a workspace-relative `/`-separated path. Throws if the path is outside the workspace. */
export function toWorkspacePath(root: string, absPath: string): string {
  if (!isInsideRoot(root, absPath)) {
    throw new Error(`Path "${absPath}" is outside the workspace "${root}".`)
  }
  return toPosix(relative(root, absPath))
}

/** Resolves a workspace-relative (or absolute) path to an absolute path. Throws if it points outside the workspace. */
export function toAbsolutePath(root: string, inputPath: string): string {
  const absPath = resolve(root, expandHome(inputPath))
  if (!isInsideRoot(root, absPath)) {
    throw new Error(`Path "${inputPath}" is outside the workspace "${root}".`)
  }
  return absPath
}
