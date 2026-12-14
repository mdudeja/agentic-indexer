import type { IndexContext } from 'src/core/context'
import { LspManager } from './lsp/LspManager'

/** Optional enrichment attached to a tool context. Everything is off unless enabled in config. */
export type Addons = {
  lsp: LspManager
  /** Stops anything the add-ons started (language servers). */
  stop(): Promise<void>
}

export function createAddons(ctx: IndexContext): Addons {
  const lsp = new LspManager(ctx)
  return { lsp, stop: () => lsp.stop() }
}
