import { join } from 'node:path'
import type { Workspace } from 'src/config/workspace'
import { isBinary, type ContentClass, type FileEntry } from 'src/core/inventory'
import { mapLimit } from 'src/utils/async'
import {
  findDeclarations,
  isFirstClassPath,
  isPackageLanguage,
  moduleReferences,
  type ModuleRef,
} from './oracles'
import {
  bareMentions,
  containsWord,
  isSearchableName,
  mentionedNames,
  qualifiedMentions,
} from './textScan'
import type {
  Declaration,
  IndexedFileInfo,
  IndexedSymbolInfo,
  IndexReader,
} from './types'

const READ_CONCURRENCY = 32

/** What doctor learned about one workspace file by comparing disk with the index. */
export type ScannedFile = {
  path: string
  content: ContentClass
  firstClass: boolean
  indexed: IndexedFileInfo | null
  /** Null when the file is not indexed or not text. */
  hashMatches: boolean | null
  /** Oracle declarations; empty for non-first-class or non-text files. */
  declarations: Declaration[]
  symbols: IndexedSymbolInfo[]
  /** Symbols whose name is not on their recorded line, in a file whose hash matches. */
  staleSymbols: IndexedSymbolInfo[]
  /** Rows that differ after re-extraction; null when not checked. */
  reextractDiff: number | null
}

/** Pass 1: reads every workspace file once and compares it with the index. */
export function scanWorkspace(
  ws: Workspace,
  inventory: FileEntry[],
  indexed: Map<string, IndexedFileInfo>,
  reader: IndexReader,
): Promise<ScannedFile[]> {
  return mapLimit(inventory, READ_CONCURRENCY, (entry) =>
    scanFile(ws, entry, indexed.get(entry.path) ?? null, reader),
  )
}

async function scanFile(
  ws: Workspace,
  entry: FileEntry,
  indexed: IndexedFileInfo | null,
  reader: IndexReader,
): Promise<ScannedFile> {
  const firstClass = isFirstClassPath(entry.path)
  const symbols = indexed ? reader.symbolsInFile(entry.path) : []
  const base: ScannedFile = {
    path: entry.path,
    content: 'too_large',
    firstClass,
    indexed,
    hashMatches: null,
    declarations: [],
    symbols,
    staleSymbols: [],
    reextractDiff: null,
  }
  if (entry.size > ws.config.max_file_bytes) return base

  const bytes = await Bun.file(join(ws.root, entry.path)).bytes()
  if (isBinary(bytes)) return { ...base, content: 'binary' }

  const text = new TextDecoder().decode(bytes)
  const hashMatches = indexed
    ? reader.hashContent(bytes) === indexed.hash
    : null
  const canTrustRows = hashMatches === true
  return {
    ...base,
    content: 'text',
    hashMatches,
    declarations: firstClass ? findDeclarations(entry.path, text) : [],
    staleSymbols: canTrustRows
      ? findStaleSymbols(symbols, text.split(/\r?\n/))
      : [],
    reextractDiff:
      canTrustRows && reader.reextractDiff
        ? await reader.reextractDiff(entry.path)
        : null,
  }
}

/** Returns symbols whose name does not appear as a word on their recorded line. Names that are not plain identifiers are not checked. */
export function findStaleSymbols(
  symbols: IndexedSymbolInfo[],
  lines: string[],
): IndexedSymbolInfo[] {
  return symbols.filter((symbol) => {
    if (!isSearchableName(symbol.name)) return false
    const line = lines[symbol.line - 1]
    return line === undefined || !containsWord(line, symbol.name)
  })
}

/** What pass 2 learns: which files mention each name, and which modules each file refers to. */
export type MentionScan = {
  mentions: Map<string, Set<string>>
  modulesByFile: Map<string, ModuleRef[]>
  /** `qualifier.name` pairs per file, for names of interest (Go cross-package use is always qualified). */
  qualifiedByFile: Map<string, Set<string>>
  /** Names used unqualified per file (Go same-package use is always unqualified). */
  bareByFile: Map<string, Set<string>>
}

/** Pass 2: for each name, the first-class text files that mention it as a whole identifier, plus each file's module references. */
export async function collectMentions(
  ws: Workspace,
  scans: ScannedFile[],
  names: ReadonlySet<string>,
): Promise<MentionScan> {
  const mentions = new Map<string, Set<string>>()
  const modulesByFile = new Map<string, ModuleRef[]>()
  const qualifiedByFile = new Map<string, Set<string>>()
  const bareByFile = new Map<string, Set<string>>()
  const files = scans.filter(
    (scan) => scan.firstClass && scan.content === 'text',
  )
  await mapLimit(files, READ_CONCURRENCY, async (scan) => {
    const text = await Bun.file(join(ws.root, scan.path)).text()
    modulesByFile.set(scan.path, moduleReferences(scan.path, text))
    qualifiedByFile.set(scan.path, qualifiedMentions(text, names))
    if (isPackageLanguage(scan.path))
      bareByFile.set(scan.path, bareMentions(text, names))
    for (const name of mentionedNames(text, names)) {
      const set = mentions.get(name) ?? new Set<string>()
      set.add(scan.path)
      mentions.set(name, set)
    }
  })
  return { mentions, modulesByFile, qualifiedByFile, bareByFile }
}
