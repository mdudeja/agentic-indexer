import type { FileStat } from 'src/store/IndexStore'
import type { DirtyMark } from 'src/store/schema'
import { isWatcherLive } from 'src/watcher/leadership'
import type { IndexContext } from './context'
import {
  indexEntry,
  refreshFile,
  statsMatch,
  type RefreshOutcome,
} from './indexFile'
import {
  ignoredPaths,
  listWorkspaceFiles,
  statWorkspaceFile,
  type FileEntry,
} from './inventory'

/** What a tool is about to read: specific files, or the whole workspace. */
export type FreshnessScope = 'repo' | { paths: string[] }

export type FreshnessOptions = {
  /** Stop indexing after this many milliseconds; the rest is reported as pending. Default: no limit. */
  budgetMs?: number
  /**
   * Trust the watcher leader's dirty marks instead of reconciling the whole inventory. Only
   * the watcher's own pre-warm passes use this: a mark can lag a write by the event latency
   * plus debounce, so answers to tools always come from a full stat reconcile.
   */
  trustWatcher?: boolean
}

export type FreshnessReport = {
  /** How the repo was checked; `files` for a file scope. */
  mode: 'files' | 'full' | 'dirty'
  /** Paths whose rows were rewritten. */
  indexed: string[]
  /** Subset of `indexed` that was not in the index before (new files). */
  added: string[]
  removed: string[]
  /** Paths not yet checked because the budget ran out. They stay marked dirty. */
  pending: string[]
}

/**
 * Verifies the index against disk for `scope` before a tool reads it, re-indexing whatever
 * changed. Repo scope lists the inventory and compares size+mtime of every file (milliseconds
 * when nothing changed); the watcher's pre-warming keeps that comparison from finding work. Runs serially within a process; other processes may run concurrently because every
 * write is an idempotent per-file replace.
 */
export function ensureFresh(
  ctx: IndexContext,
  scope: FreshnessScope,
  options: FreshnessOptions = {},
): Promise<FreshnessReport> {
  const deadline = Date.now() + (options.budgetMs ?? Number.POSITIVE_INFINITY)
  return ctx.serial(async () => {
    if (scope !== 'repo') return refreshPaths(ctx, scope.paths, deadline)
    const inventoryChanged = !inventoryMatches(ctx)
    if (options.trustWatcher && !inventoryChanged && isWatcherLive(ctx.store))
      return processDirty(ctx, deadline)
    const report = await fullReconcile(ctx, deadline)
    if (report.pending.length === 0) recordInventory(ctx)
    return report
  })
}

const INVENTORY_KEY = 'inventory_fingerprint'

/** Fingerprint of the config that decides which files are in the inventory. */
export function inventoryFingerprint(ctx: IndexContext): string {
  return JSON.stringify(ctx.ws.config.ignore_patterns)
}

/**
 * False when the ignore patterns changed since the last complete reconcile. A live watcher
 * cannot notice that (the config lives in the ignored data directory), so a full reconcile
 * is forced.
 */
function inventoryMatches(ctx: IndexContext): boolean {
  return ctx.store.getMeta(INVENTORY_KEY) === inventoryFingerprint(ctx)
}

function recordInventory(ctx: IndexContext): void {
  ctx.store.setMeta(INVENTORY_KEY, inventoryFingerprint(ctx))
}

/** Accumulates outcomes into a report. */
class ReportBuilder {
  readonly indexed: string[] = []
  readonly added: string[] = []
  readonly removed: string[] = []
  readonly pending: string[] = []

  add(path: string, outcome: RefreshOutcome, wasIndexed: boolean): void {
    if (outcome === 'indexed') this.indexed.push(path)
    if (outcome === 'indexed' && !wasIndexed) this.added.push(path)
    if (outcome === 'removed') this.removed.push(path)
  }

  build(mode: FreshnessReport['mode']): FreshnessReport {
    return {
      mode,
      indexed: this.indexed,
      added: this.added,
      removed: this.removed,
      pending: this.pending,
    }
  }
}

/** File scope: checks each path; a path not yet indexed is added unless the inventory would ignore it. */
async function refreshPaths(
  ctx: IndexContext,
  paths: string[],
  deadline: number,
): Promise<FreshnessReport> {
  const report = new ReportBuilder()
  const unique = [...new Set(paths)]
  const unknown = unique.filter((path) => !ctx.store.getFile(path))
  const ignored = await ignoredPaths(ctx.ws, unknown)
  for (const path of unique) {
    if (ignored.has(path)) continue
    if (Date.now() > deadline) {
      report.pending.push(path)
      continue
    }
    const previous = ctx.store.getFile(path)
    report.add(path, await refreshFile(ctx, path, previous), previous !== null)
  }
  ctx.store.markDirty(report.pending)
  return report.build('files')
}

/** Repo scope without a live watcher: diffs the inventory against the index (adds, changes, deletions). */
async function fullReconcile(
  ctx: IndexContext,
  deadline: number,
): Promise<FreshnessReport> {
  const marksBefore = ctx.store.listDirty()
  const inventory = await listWorkspaceFiles(ctx.ws)
  const stats = ctx.store.fileStats()
  const report = new ReportBuilder()

  const present = new Set(inventory.map((entry) => entry.path))
  const gone = [...stats.keys()].filter((path) => !present.has(path))
  ctx.store.removeFiles(gone)
  report.removed.push(...gone)

  const changed = inventory.filter((entry) => needsCheck(entry, stats))
  await indexWithinBudget(ctx, changed, stats, deadline, report)

  ctx.store.clearDirty(marksBefore)
  ctx.store.markDirty(report.pending)
  return report.build('full')
}

/** Repo scope with a live watcher: re-checks only what the leader marked. */
async function processDirty(
  ctx: IndexContext,
  deadline: number,
): Promise<FreshnessReport> {
  const marks = ctx.store.listDirty()
  if (marks.some((mark) => isIgnoreFile(mark.path))) {
    return fullReconcile(ctx, deadline)
  }
  const report = new ReportBuilder()
  const done: DirtyMark[] = []
  for (const mark of marks) {
    if (Date.now() > deadline) {
      report.pending.push(mark.path)
      continue
    }
    for (const path of await expandMark(ctx, mark.path)) {
      const previous = ctx.store.getFile(path)
      report.add(
        path,
        await refreshFile(ctx, path, previous),
        previous !== null,
      )
    }
    done.push(mark)
  }
  ctx.store.clearDirty(done)
  return report.build('dirty')
}

/**
 * Turns a dirty mark into the paths to refresh. A mark may name a deleted directory (its
 * indexed files are refreshed, i.e. removed) or a new file the inventory ignores (skipped).
 */
async function expandMark(ctx: IndexContext, path: string): Promise<string[]> {
  if (ctx.store.getFile(path)) return [path]
  const under = ctx.store.filesUnder(path)
  if (under.length > 0) return under
  if (!(await statWorkspaceFile(ctx.ws.root, path))) return []
  const ignored = await ignoredPaths(ctx.ws, [path])
  return ignored.has(path) ? [] : [path]
}

/** Indexes entries in order until the deadline; the rest go to `report.pending`. */
async function indexWithinBudget(
  ctx: IndexContext,
  entries: FileEntry[],
  stats: Map<string, FileStat>,
  deadline: number,
  report: ReportBuilder,
): Promise<void> {
  for (const entry of entries) {
    if (Date.now() > deadline) {
      report.pending.push(entry.path)
      continue
    }
    const previous = stats.get(entry.path) ?? null
    const outcome = await indexEntry(ctx, entry, previous)
    report.add(entry.path, outcome, previous !== null)
  }
}

/** True when an inventory entry is new or its stat no longer proves it unchanged. */
function needsCheck(entry: FileEntry, stats: Map<string, FileStat>): boolean {
  const previous = stats.get(entry.path)
  return !previous || !statsMatch(previous, entry)
}

/** A change to an ignore file can add or remove many paths, so it forces a full reconcile. */
function isIgnoreFile(path: string): boolean {
  return path === '.gitignore' || path.endsWith('/.gitignore')
}
