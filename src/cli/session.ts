import { watch, type FSWatcher } from 'node:fs'
import { mkdirSync } from 'node:fs'
import { basename } from 'node:path'
import { configPathFor } from 'src/config/workspace'
import { reloadConfig } from 'src/core/context'
import { ensureFresh } from 'src/core/freshness'
import { invalidateIfStructureChanged } from 'src/tools/tool'
import type { ToolContext } from 'src/tools'
import { logInfo, logWarning } from 'src/utils/logger'
import { WorkspaceWatcher, type WatcherHooks } from 'src/watcher/Watcher'

/** A long-running process attached to a workspace: watcher plus config reloading. */
export type WorkspaceSession = {
  watcher: WorkspaceWatcher
  stop(): Promise<void>
}

/**
 * Starts the workspace watcher (leader or follower) and reloads `config.json` when it
 * changes. After every watcher pass the resolver's memo is dropped if files were added or
 * removed, so `serve` answers never use stale import resolutions.
 */
export function startSession(
  tc: ToolContext,
  hooks: WatcherHooks = {},
): WorkspaceSession {
  const { ctx } = tc
  const watcher = new WorkspaceWatcher(ctx, {
    hooks: {
      ...hooks,
      onReady: (report) => {
        invalidateIfStructureChanged(tc, report)
        hooks.onReady?.(report)
      },
      onFresh: (report) => {
        invalidateIfStructureChanged(tc, report)
        hooks.onFresh?.(report)
      },
    },
  })
  const configWatcher = watchConfig(tc)
  return {
    watcher,
    stop: async () => {
      configWatcher?.close()
      await watcher.stop()
    },
  }
}

/** Watches the config file's directory (the file itself may be created or replaced). */
function watchConfig(tc: ToolContext): FSWatcher | null {
  const configPath = configPathFor(tc.ctx.ws.root)
  const dir = configPath.slice(0, -basename(configPath).length)
  try {
    mkdirSync(dir, { recursive: true })
    return watch(dir, (_event, filename) => {
      if (filename !== basename(configPath)) return
      void applyConfigChange(tc)
    })
  } catch (error) {
    logWarning(
      `Cannot watch ${configPath}; config changes need a restart`,
      error,
    )
    return null
  }
}

async function applyConfigChange(tc: ToolContext): Promise<void> {
  try {
    const outcome = await tc.ctx.serial(() => reloadConfig(tc.ctx))
    if (outcome === 'unchanged') return
    logInfo(`Config ${outcome}; reconciling the workspace`)
    tc.resolver.invalidate()
    await ensureFresh(tc.ctx, 'repo')
  } catch (error) {
    logWarning(
      'Ignoring invalid config change; keeping the previous config',
      error,
    )
  }
}
