import { openWorkspace } from 'src/config/workspace'
import { openIndex, type IndexContext } from 'src/core/context'
import { TEXT_ONLY_EXTRACTOR } from 'src/core/extractor'
import { setLogFile } from 'src/utils/logger'
import { join } from 'node:path'

/** Opens the workspace and its index with the current extractor. Language packs replace `TEXT_ONLY_EXTRACTOR` in Phase 3. */
export async function openWorkspaceIndex(cwd: string): Promise<IndexContext> {
  const ws = await openWorkspace(cwd)
  if (ws.config.debug_logs) setLogFile(join(ws.dataDir, 'logs', 'indexer.log'))
  return openIndex(ws, TEXT_ONLY_EXTRACTOR)
}
