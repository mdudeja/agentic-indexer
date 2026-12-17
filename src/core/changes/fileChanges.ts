import type { IndexContext } from 'src/core/context'
import { readBlobs, type ChangedFile } from 'src/core/git'
import { isBinary } from 'src/core/inventory'
import { isGeneratedPath, isTestPath } from 'src/core/pathClasses'
import type { SymbolFact } from 'src/store/schema'
import { logDebug } from 'src/utils/logger'
import { diffSymbols, type SymbolChange } from './symbolDiff'

/** A changed file with its declaration-level changes. */
export type FileChange = ChangedFile & {
  /** Empty when no declaration changed (comments, formatting, non-code files). */
  symbols: SymbolChange[]
  generated: boolean
  test: boolean
}

/**
 * Declaration changes of each file since `revision`: the old text is read from git and
 * extracted in memory (nothing is written to the store), then compared with the file's
 * current rows.
 */
export async function describeChanges(
  ctx: IndexContext,
  revision: string,
  files: ChangedFile[],
): Promise<FileChange[]> {
  const oldPaths = files
    .filter((f) => f.status !== 'added')
    .map((f) => f.oldPath ?? f.path)
  const blobs = await readBlobs(ctx.ws.root, revision, oldPaths)
  return Promise.all(
    files.map(async (file) => {
      const oldPath = file.oldPath ?? file.path
      const before =
        file.status === 'added'
          ? []
          : await extractSymbols(ctx, oldPath, blobs.get(oldPath))
      const now =
        file.status === 'deleted' ? [] : ctx.store.symbolsInFile(file.path)
      return {
        ...file,
        symbols: diffSymbols(before, now),
        generated: isGeneratedPath(ctx.ws.config, file.path),
        test: isTestPath(ctx.ws.config, file.path),
      }
    }),
  )
}

/** Declarations of an old file version; none when the index would skip it (binary, too large, no language) or it does not parse. */
async function extractSymbols(
  ctx: IndexContext,
  path: string,
  blob: Uint8Array | undefined,
): Promise<SymbolFact[]> {
  const language = ctx.extractor.languageFor(path)
  if (!blob || !language) return []
  if (blob.length > ctx.ws.config.max_file_bytes || isBinary(blob)) return []
  try {
    const text = new TextDecoder().decode(blob)
    return (await ctx.extractor.extract(path, text, language)).facts.symbols
  } catch (error) {
    logDebug(`changes: could not extract the old version of ${path}`, error)
    return []
  }
}
