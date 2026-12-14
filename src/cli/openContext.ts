import { openWorkspace } from 'src/config/workspace'
import { openIndex, type IndexContext } from 'src/core/context'
import { defaultRegistry } from 'src/languages'
import { setLogFile } from 'src/utils/logger'
import { join } from 'node:path'

/** Opens the workspace and its index with the language-pack registry as extractor. */
export async function openWorkspaceIndex(cwd: string): Promise<IndexContext> {
  const ws = await openWorkspace(cwd)
  if (ws.config.debug_logs) setLogFile(join(ws.dataDir, 'logs', 'indexer.log'))
  return openIndex(ws, defaultRegistry())
}
