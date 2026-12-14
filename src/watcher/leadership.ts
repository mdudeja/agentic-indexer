import type { IndexStore } from 'src/store/IndexStore'

const DEFAULT_HEARTBEAT_MS = 5000

/** How often the leader refreshes its heartbeat (and followers retry leadership). Overridable with `IDXR_WATCHER_HEARTBEAT_MS`. */
export function heartbeatIntervalMs(): number {
  const value = Number(process.env.IDXR_WATCHER_HEARTBEAT_MS)
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_HEARTBEAT_MS
}

/** A leader whose heartbeat is older than this is considered gone. */
export function staleAfterMs(): number {
  return heartbeatIntervalMs() * 3
}

/** Returns true when a process with this pid exists (EPERM means it exists but belongs to someone else). */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM'
  }
}

/** True when a live leader has finished its initial reconcile and is marking every change, so dirty marks alone describe what changed. */
export function isWatcherLive(store: IndexStore, now = Date.now()): boolean {
  const leader = store.getLeader()
  if (!leader?.ready) return false
  if (now - leader.heartbeatAt > staleAfterMs()) return false
  return isProcessAlive(leader.pid)
}
