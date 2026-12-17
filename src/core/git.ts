import { logDebug } from 'src/utils/logger'

/**
 * Git plumbing used by the inventory and the git-aware tools. Every function returns null
 * (or a plain failure) when git is missing or `root` is not inside a work tree, so callers
 * can fall back instead of failing. Paths are relative to `root`, which may be a
 * subdirectory of the repository.
 */

export type GitResult = { stdout: string; stderr: string; exitCode: number }

/** Runs git in `cwd`; returns null when git cannot be started. */
export async function runGit(
  cwd: string,
  args: string[],
  stdin?: string,
): Promise<GitResult | null> {
  const result = await runGitBytes(cwd, args, stdin)
  if (!result) return null
  return { ...result, stdout: new TextDecoder().decode(result.stdout) }
}

/** `runGit` with raw stdout, for output that carries byte counts (`cat-file --batch`). */
async function runGitBytes(
  cwd: string,
  args: string[],
  stdin?: string,
): Promise<{ stdout: Uint8Array; stderr: string; exitCode: number } | null> {
  try {
    const proc = Bun.spawn(['git', ...args], {
      cwd,
      stdin: stdin === undefined ? 'ignore' : new TextEncoder().encode(stdin),
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).bytes(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    return { stdout, stderr, exitCode }
  } catch (error) {
    logDebug(`git ${args[0]} unavailable`, error)
    return null
  }
}

/** Splits NUL-separated git output (`-z`), dropping empty entries. */
export function splitNul(text: string): string[] {
  return text.split('\0').filter(Boolean)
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
export async function gitCheckIgnore(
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

/** Commits per path within the window, or null outside git. */
export async function gitChurn(
  root: string,
  since: string,
): Promise<Map<string, number> | null> {
  const result = await runGit(root, [
    'log',
    `--since=${since}`,
    '--no-renames',
    '--name-only',
    '--format=%x00',
  ])
  if (!result || result.exitCode !== 0) return null
  const counts = new Map<string, number>()
  for (const commit of result.stdout.split('\0')) {
    for (const path of new Set(commit.split('\n').filter(Boolean)))
      counts.set(path, (counts.get(path) ?? 0) + 1)
  }
  return counts
}

// ---------------------------------------------------------------------------------------------
// Changes since a revision
// ---------------------------------------------------------------------------------------------

export type ChangeStatus = 'added' | 'modified' | 'deleted' | 'renamed'

/** A file that differs between a revision and the working tree. */
export type ChangedFile = {
  path: string
  /** Where a renamed file was in the revision. */
  oldPath?: string
  status: ChangeStatus
}

export type ChangedFiles =
  | { ok: true; revision: string; files: ChangedFile[] }
  | { ok: false; reason: string }

/**
 * Files that differ between `since` and the working tree: the tracked diff (renames
 * detected) plus untracked, not-ignored files. An untracked file whose content the revision
 * already holds at the same path is unchanged; one whose content matches a deleted file is
 * that file, renamed. Sorted by path.
 */
export async function changedFiles(
  root: string,
  since: string,
): Promise<ChangedFiles> {
  const revision = await resolveCommit(root, since)
  if (!revision.ok) return revision
  const diff = await runGit(root, [
    'diff',
    '--name-status',
    '-z',
    '-M',
    '--relative',
    revision.sha,
    '--',
  ])
  if (!diff || diff.exitCode !== 0)
    return { ok: false, reason: `git diff failed: ${diff?.stderr.trim()}` }
  const tracked = parseNameStatus(diff.stdout)
  const untracked = await gitListUntracked(root)
  const files = await classifyUntracked(root, revision.sha, tracked, untracked)
  return {
    ok: true,
    revision: revision.sha,
    files: files.sort((a, b) => a.path.localeCompare(b.path)),
  }
}

/** Resolves a revision to a commit id, or explains why it cannot be used. */
async function resolveCommit(
  root: string,
  rev: string,
): Promise<{ ok: true; sha: string } | { ok: false; reason: string }> {
  const inside = await runGit(root, ['rev-parse', '--is-inside-work-tree'])
  if (!inside) return { ok: false, reason: 'git is not available.' }
  if (inside.exitCode !== 0 || inside.stdout.trim() !== 'true')
    return { ok: false, reason: 'this workspace is not a git repository.' }
  const result = await runGit(root, [
    'rev-parse',
    '--verify',
    '--quiet',
    '--end-of-options',
    `${rev}^{commit}`,
  ])
  if (!result || result.exitCode !== 0)
    return {
      ok: false,
      reason: `"${rev}" is not a commit in this repository${rev === 'HEAD' ? ' (no commits yet?)' : ''}.`,
    }
  return { ok: true, sha: result.stdout.trim() }
}

/** Parses `git diff --name-status -z` output: `M\0path\0`, `R100\0old\0new\0`. */
export function parseNameStatus(output: string): ChangedFile[] {
  const fields = output.split('\0')
  const files: ChangedFile[] = []
  for (let i = 0; i < fields.length;) {
    const code = fields[i++]?.[0]
    if (!code) continue
    if (code === 'R' || code === 'C') {
      const oldPath = fields[i++]!
      const path = fields[i++]!
      files.push(
        code === 'R'
          ? { path, oldPath, status: 'renamed' }
          : { path, status: 'added' },
      )
      continue
    }
    const path = fields[i++]!
    const status: ChangeStatus =
      code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified'
    files.push({ path, status })
  }
  return files
}

async function gitListUntracked(root: string): Promise<string[]> {
  const result = await runGit(root, [
    'ls-files',
    '-o',
    '--exclude-standard',
    '-z',
  ])
  if (!result || result.exitCode !== 0) return []
  return splitNul(result.stdout)
}

/**
 * Adds untracked files to the tracked changes. One the revision holds at the same path (it
 * was untracked since, so the diff calls it deleted) is unchanged when its content is the
 * same, else modified. One whose content matches a deleted file is that file, renamed.
 * Anything else is added.
 */
async function classifyUntracked(
  root: string,
  sha: string,
  tracked: ChangedFile[],
  untracked: string[],
): Promise<ChangedFile[]> {
  if (untracked.length === 0) return tracked
  const [current, inRevision] = await Promise.all([
    hashObjects(root, untracked),
    blobIds(root, sha, [
      ...new Set([...untracked, ...tracked.map((f) => f.path)]),
    ]),
  ])
  const untrackedSet = new Set(untracked)
  const result = tracked.filter((f) => !untrackedSet.has(f.path))
  const deletedByBlob = new Map<string, ChangedFile>()
  for (const file of result) {
    const blob = inRevision.get(file.path)
    if (file.status === 'deleted' && blob) deletedByBlob.set(blob, file)
  }
  for (const path of untracked) {
    const blob = current.get(path)
    const before = inRevision.get(path)
    if (before) {
      if (blob !== before) result.push({ path, status: 'modified' })
      continue
    }
    const moved = blob ? deletedByBlob.get(blob) : undefined
    if (moved && result.includes(moved)) {
      result.splice(result.indexOf(moved), 1, {
        path,
        oldPath: moved.path,
        status: 'renamed',
      })
      continue
    }
    result.push({ path, status: 'added' })
  }
  return result
}

/** Blob ids of working-tree files, as git would store them. */
async function hashObjects(
  root: string,
  paths: string[],
): Promise<Map<string, string>> {
  const usable = paths.filter((path) => !path.includes('\n'))
  const result = await runGit(
    root,
    ['hash-object', '--stdin-paths'],
    usable.join('\n') + '\n',
  )
  if (!result || result.exitCode !== 0) return new Map()
  const ids = result.stdout.split('\n')
  return new Map(usable.map((path, i) => [path, ids[i] ?? '']))
}

/** Blob ids of paths in a revision; paths it does not hold are left out. */
async function blobIds(
  root: string,
  rev: string,
  paths: string[],
): Promise<Map<string, string>> {
  const usable = paths.filter((path) => !path.includes('\n'))
  if (usable.length === 0) return new Map()
  const result = await runGit(
    root,
    ['cat-file', '--batch-check=%(objectname) %(objecttype)'],
    usable.map((path) => `${rev}:./${path}`).join('\n') + '\n',
  )
  if (!result || result.exitCode !== 0) return new Map()
  const ids = new Map<string, string>()
  result.stdout.split('\n').forEach((line, i) => {
    const [id, type] = line.split(' ')
    if (type === 'blob' && usable[i]) ids.set(usable[i], id!)
  })
  return ids
}

/**
 * Contents of `paths` in revision `rev`, read in one `cat-file --batch` call. Paths the
 * revision does not hold as a file are left out.
 */
export async function readBlobs(
  root: string,
  rev: string,
  paths: string[],
): Promise<Map<string, Uint8Array>> {
  const usable = paths.filter((path) => !path.includes('\n'))
  if (usable.length === 0) return new Map()
  const result = await runGitBytes(
    root,
    ['cat-file', '--batch'],
    usable.map((path) => `${rev}:./${path}`).join('\n') + '\n',
  )
  if (!result || result.exitCode !== 0) return new Map()
  return parseBatch(result.stdout, usable)
}

/** Splits `cat-file --batch` output (`<id> <type> <size>\n<bytes>\n`, or `<spec> missing\n`) into blobs by path. */
function parseBatch(out: Uint8Array, paths: string[]): Map<string, Uint8Array> {
  const blobs = new Map<string, Uint8Array>()
  const decoder = new TextDecoder()
  let offset = 0
  for (const path of paths) {
    const newline = out.indexOf(10, offset)
    if (newline < 0) break
    const header = decoder.decode(out.subarray(offset, newline)).split(' ')
    offset = newline + 1
    if (header.length !== 3) continue
    const size = Number(header[2])
    const bytes = out.subarray(offset, offset + size)
    offset += size + 1
    if (header[1] === 'blob') blobs.set(path, bytes)
  }
  return blobs
}
