import { join } from 'node:path'
import type { FileStat } from 'src/store/IndexStore'
import { NO_FACTS, type FileFacts, type FileRow } from 'src/store/schema'
import type { IndexContext } from './context'
import { hashContent } from './hash'
import { isBinary, statWorkspaceFile, type FileEntry } from './inventory'

/** What refreshing one file did. */
export type RefreshOutcome = 'unchanged' | 'touched' | 'indexed' | 'removed'

/**
 * Stat changes within this window before indexing time are "racy": a same-size edit in the
 * same mtime tick would be invisible to a size+mtime check, so such files are re-hashed
 * until a later check sees them settled (the same rule git uses for its index).
 */
export const RACY_WINDOW_MS = 2000

/** Returns true when the stored size and mtime can be trusted to mean "content unchanged". */
export function statsMatch(previous: FileStat, entry: FileEntry): boolean {
  if (previous.size !== entry.size || previous.mtimeMs !== entry.mtimeMs)
    return false
  return previous.mtimeMs < previous.indexedAt - RACY_WINDOW_MS
}

/** Brings one path's index entry in line with disk:
 * removes it if the file is gone, otherwise checks it and re-indexes if needed.
 * */
export async function refreshFile(
  ctx: IndexContext,
  path: string,
  previous: FileStat | null,
): Promise<RefreshOutcome> {
  const entry = await statWorkspaceFile(ctx.ws.root, path)
  if (!entry) {
    if (!previous) return 'unchanged'
    ctx.store.removeFiles([path])
    return 'removed'
  }
  if (previous && statsMatch(previous, entry)) return 'unchanged'
  return indexEntry(ctx, entry, previous)
}

/**
 * Indexes a file whose stat is known. If its content hash equals the stored one only the stat
 * is updated. The stat is taken before reading, so a write during indexing leaves a newer
 * mtime on disk and the next check re-indexes.
 */
export async function indexEntry(
  ctx: IndexContext,
  entry: FileEntry,
  previous: FileStat | null,
): Promise<Exclude<RefreshOutcome, 'removed'>> {
  const now = Date.now()
  const base = {
    path: entry.path,
    size: entry.size,
    mtimeMs: entry.mtimeMs,
    indexedAt: now,
  }
  if (entry.size > ctx.ws.config.max_file_bytes) {
    ctx.store.replaceFile(skippedRow(base, '', 'too_large'), NO_FACTS)
    return 'indexed'
  }

  const bytes = await Bun.file(join(ctx.ws.root, entry.path)).bytes()
  const hash = hashContent(bytes)
  if (previous && previous.hash === hash) {
    ctx.store.touchFile(entry.path, entry.size, entry.mtimeMs, now)
    return 'touched'
  }
  if (isBinary(bytes)) {
    ctx.store.replaceFile(skippedRow(base, hash, 'binary'), NO_FACTS)
    return 'indexed'
  }

  const text = new TextDecoder().decode(bytes)
  const { row, facts } = await extractText(ctx, { ...base, hash }, text)
  ctx.store.replaceFile(row, facts)
  return 'indexed'
}

type BaseRow = Pick<FileRow, 'path' | 'size' | 'mtimeMs' | 'indexedAt'>

/** Runs the extractor on a text file and builds its `files` row. Extraction failures become `parse_error` rows with no facts. */
async function extractText(
  ctx: IndexContext,
  base: BaseRow & { hash: string },
  text: string,
): Promise<{ row: FileRow; facts: FileFacts }> {
  const lineCount = countLines(text)
  const language = ctx.extractor.languageFor(base.path)
  const row = { ...base, language, lineCount, error: null }
  if (!language) {
    return { row: { ...row, status: 'text_only' }, facts: NO_FACTS }
  }
  try {
    const { facts, warning } = await ctx.extractor.extract(
      base.path,
      text,
      language,
    )
    return { row: { ...row, status: 'indexed', error: warning }, facts }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      row: { ...row, status: 'parse_error', error: message },
      facts: NO_FACTS,
    }
  }
}

/** Row for a file that is tracked but not read: binary or over the size limit. */
function skippedRow(
  base: BaseRow,
  hash: string,
  reason: 'binary' | 'too_large',
): FileRow {
  return {
    ...base,
    hash,
    language: null,
    status: 'skipped',
    error: reason,
    lineCount: 0,
  }
}

/** Number of lines, counting a final line without a trailing newline. */
export function countLines(text: string): number {
  if (text === '') return 0
  let count = 0
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) count++
  return text.endsWith('\n') ? count : count + 1
}
