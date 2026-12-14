import { join } from 'node:path'
import type { Config } from 'src/config/schema'
import type { Workspace } from 'src/config/workspace'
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
