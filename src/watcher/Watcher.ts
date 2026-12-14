import { watch, type FSWatcher } from 'chokidar'
import type { Stats } from 'node:fs'
import { basename, dirname, relative } from 'node:path'
import type { IndexContext } from 'src/core/context'
import { ensureFresh, type FreshnessReport } from 'src/core/freshness'
import { GitignoreTree } from 'src/core/ignoreRules'
import { logDebug, logWarning } from 'src/utils/logger'
import { toPosix } from 'src/utils/paths'
import { heartbeatIntervalMs, isProcessAlive, staleAfterMs } from './leadership'

export type WatcherRole = 'leader' | 'follower' | 'stopped'

/** Optional callbacks, mainly for tests and the CLI. */
export type WatcherHooks = {
  onRole?(role: WatcherRole): void
  /** The leader finished its initial reconcile and marks every change from now on. */
  onReady?(report: FreshnessReport): void
  onMarked?(paths: string[]): void
  /** A pre-warm pass after changes finished. */
  onFresh?(report: FreshnessReport): void
  onError?(error: unknown): void
}

export type WatcherOptions = {
  hooks?: WatcherHooks
  /** Identity used for leadership; defaults to this process. Tests use distinct values. */
  pid?: number
  /** Delay that batches bursts of file events into one dirty write and pre-warm. */
  debounceMs?: number
}

/**
 * Keeps one watcher per workspace across processes. Every process runs one of these: the
 * leader watches the tree and only marks changed paths dirty (then pre-warms the index); the
 * others stay followers and take over if the leader's heartbeat stops.
 */
export class WorkspaceWatcher {
  private role: WatcherRole = 'follower'
  private fsWatcher: FSWatcher | null = null
  private readonly heartbeat: ReturnType<typeof setInterval>
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private readonly changed = new Set<string>()
  private readonly pid: number
  private readonly hooks: WatcherHooks
  private readonly debounceMs: number
  /** Set after a watcher error: this process stops trying to lead. */
  private disabled = false

  constructor(
    private readonly ctx: IndexContext,
    options: WatcherOptions = {},
  ) {
    this.pid = options.pid ?? process.pid
    this.hooks = options.hooks ?? {}
    this.debounceMs = options.debounceMs ?? 100
    this.heartbeat = setInterval(() => this.tick(), heartbeatIntervalMs())
    this.tick()
  }

  get currentRole(): WatcherRole {
    return this.role
  }

  /** Stops watching and gives up leadership. */
  async stop(): Promise<void> {
    clearInterval(this.heartbeat)
    await this.demote()
    this.setRole('stopped')
  }

  /** Leader: refresh the heartbeat (demote if leadership was taken over). Follower: try to take over. */
  private tick(): void {
    if (this.role === 'stopped' || this.disabled) return
    const now = Date.now()
    if (this.role === 'leader') {
      if (this.ctx.store.heartbeat(this.pid, now)) return
      logWarning('Lost watcher leadership; continuing as follower.')
      void this.demote()
      return
    }
    const acquired = this.ctx.store.tryAcquireLeader(
      this.pid,
      now,
      staleAfterMs(),
      isProcessAlive,
    )
    if (acquired) void this.lead()
  }

  /** Starts watching, runs the initial reconcile, then announces readiness. */
  private async lead(): Promise<void> {
    this.setRole('leader')
    const tree = new GitignoreTree(this.ctx.ws)
    const fsWatcher = watch(this.ctx.ws.root, {
      ignoreInitial: true,
      followSymlinks: false,
      ignored: (absPath: string, stats?: Stats) =>
        this.isIgnored(tree, absPath, stats),
    })
    this.fsWatcher = fsWatcher
    fsWatcher.on('all', (_event, absPath) => this.onEvent(tree, absPath))
    fsWatcher.on('error', (error) => void this.fail(error))
    await new Promise<void>((resolve) => fsWatcher.once('ready', resolve))
    if (this.fsWatcher !== fsWatcher) return

    const report = await ensureFresh(this.ctx, 'repo')
    if (this.fsWatcher !== fsWatcher) return
    this.ctx.store.setLeaderReady(this.pid, true)
    this.hooks.onReady?.(report)
  }

  private isIgnored(tree: GitignoreTree, absPath: string, stats?: Stats) {
    const rel = toPosix(relative(this.ctx.ws.root, absPath))
    if (rel === '' || rel.startsWith('..')) return false
    return tree.isIgnored(stats?.isDirectory() ? `${rel}/` : rel)
  }

  private onEvent(tree: GitignoreTree, absPath: string): void {
    const rel = toPosix(relative(this.ctx.ws.root, absPath))
    if (rel === '' || rel.startsWith('..')) return
    if (basename(rel) === '.gitignore') {
      const dir = dirname(rel)
      tree.invalidate(dir === '.' ? '' : dir)
    }
    this.changed.add(rel)
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = setTimeout(() => void this.flush(), this.debounceMs)
  }

  /** Writes the batched changes as dirty marks, then pre-warms the index. */
  private async flush(): Promise<void> {
    this.flushTimer = null
    const paths = [...this.changed]
    this.changed.clear()
    if (paths.length === 0 || this.role !== 'leader') return
    this.ctx.store.markDirty(paths)
    this.hooks.onMarked?.(paths)
    try {
      this.hooks.onFresh?.(
        await ensureFresh(this.ctx, 'repo', { trustWatcher: true }),
      )
    } catch (error) {
      logWarning('Pre-warming the index failed', error)
      this.hooks.onError?.(error)
    }
  }

  /** A broken watcher (e.g. inotify limit) must not claim the repo is clean: resign and stay a follower. */
  private async fail(error: unknown): Promise<void> {
    logWarning(
      'File watcher failed; falling back to full reconciles on each query.',
      error,
    )
    this.hooks.onError?.(error)
    this.disabled = true
    await this.demote()
  }

  /** Stops watching and releases leadership if held. */
  private async demote(): Promise<void> {
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = null
    const fsWatcher = this.fsWatcher
    this.fsWatcher = null
    if (this.role === 'leader') {
      this.ctx.store.releaseLeader(this.pid)
      this.setRole('follower')
    }
    if (fsWatcher) await fsWatcher.close()
    logDebug('Watcher demoted')
  }

  private setRole(role: WatcherRole): void {
    if (this.role === role) return
    this.role = role
    this.hooks.onRole?.(role)
  }
}
