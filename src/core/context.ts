import { join } from 'node:path'
import type { Config } from 'src/config/schema'
import { loadConfig, type Workspace } from 'src/config/workspace'
import { IndexStore } from 'src/store/IndexStore'
import { TEXT_ONLY_EXTRACTOR, type Extractor } from './extractor'

/** Everything indexing and freshness need, opened once per process and workspace. */
export type IndexContext = {
  ws: Workspace
  store: IndexStore
  extractor: Extractor
  /** Runs tasks one at a time within this process, so concurrent freshness passes don't duplicate work. */
  serial: <T>(task: () => Promise<T>) => Promise<T>
}

/** Path of the index database for a workspace. */
export function indexDbPath(ws: Workspace): string {
  return join(ws.dataDir, 'index.db')
}

/** Config settings that change what gets stored. Changing one rebuilds the index. */
export function settingsFingerprint(config: Config): string {
  return `max_file_bytes=${config.max_file_bytes}`
}

/** Opens the workspace index with the given extractor. */
export function openIndex(
  ws: Workspace,
  extractor: Extractor = TEXT_ONLY_EXTRACTOR,
  dbPath = indexDbPath(ws),
): IndexContext {
  const store = IndexStore.open(dbPath, {
    extractorVersion: extractor.version,
    settingsFingerprint: settingsFingerprint(ws.config),
  })
  return { ws, store, extractor, serial: createSerialQueue() }
}

/** Returns a function that runs async tasks strictly one after another. */
export function createSerialQueue(): IndexContext['serial'] {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(task: () => Promise<T>) => {
    const run = tail.then(task, task)
    tail = run.catch(() => {})
    return run
  }
}

/**
 * Re-reads the workspace config. A change to a storage setting (see `settingsFingerprint`)
 * reopens the store, which rebuilds the index; any other change (e.g. `ignore_patterns`) is
 * picked up by the next repo-scope freshness pass through the inventory fingerprint.
 */
export async function reloadConfig(
  ctx: IndexContext,
  dbPath = indexDbPath(ctx.ws),
): Promise<'unchanged' | 'reloaded' | 'rebuilt'> {
  const config = await loadConfig(ctx.ws.root)
  if (JSON.stringify(config) === JSON.stringify(ctx.ws.config))
    return 'unchanged'
  const rebuild =
    settingsFingerprint(config) !== settingsFingerprint(ctx.ws.config)
  ctx.ws.config = config
  if (!rebuild) return 'reloaded'
  ctx.store.close()
  ctx.store = IndexStore.open(dbPath, {
    extractorVersion: ctx.extractor.version,
    settingsFingerprint: settingsFingerprint(config),
  })
  return 'rebuilt'
}
