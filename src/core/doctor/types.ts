/** Status of a file in an index. v1 has no status column, so its files read as `indexed`. */
export type IndexedFileStatus =
  'indexed' | 'text_only' | 'parse_error' | 'skipped'

export type IndexedFileInfo = {
  path: string
  hash: string
  status: IndexedFileStatus
}

export type IndexedSymbolInfo = {
  name: string
  /** 1-based line of the symbol's name (or of its declaration when the index has no name position). */
  line: number
  exported: boolean
}

/** Read-only view of an index, just enough for `doctor`. Implemented once for the v1 database (baselines) and once for the v2 store. */
export interface IndexReader {
  /** Shown in the report header. */
  readonly label: string
  listFiles(): IndexedFileInfo[]
  symbolsInFile(path: string): IndexedSymbolInfo[]
  /** Files (other than the defining file) that the index says use the symbol, as its "find usages" answer would report them. */
  usageFiles(target: {
    filePath: string
    name: string
  }): Set<string> | Promise<Set<string>>
  /** Files with a same-name reference the index could not link to the symbol (reported separately). */
  nameOnlyFiles?(target: {
    filePath: string
    name: string
  }): Promise<Set<string>>
  /** Hashes file content the same way the index does, so hashes can be compared. */
  hashContent(bytes: Uint8Array): string
  /** Re-extracts a file with the current extractor and returns the number of rows that differ from the stored ones. Absent when the index cannot be re-extracted (v1). */
  reextractDiff?(path: string): Promise<number>
  close(): void
}

/** A top-level declaration found by a doctor oracle (regex, independent of tree-sitter). */
export type Declaration = {
  name: string
  /** 1-based. */
  line: number
  exported: boolean
  /** A method or other member (Go receiver functions, functions inside Rust `impl`): never used by bare name, so not a usage target. */
  member?: boolean
}

/** Pass/fail result of one target from the plan's *Verification* section. */
export type TargetResult = {
  id: string
  label: string
  /** Human-readable value, e.g. `87.1% (913/1048)`. */
  value: string
  target: string
  pass: boolean
  /** Set when the check could not run against this index. */
  unavailable?: string
}

export type Example = { location: string; detail?: string }

export type DoctorReport = {
  reader: string
  root: string
  inventory: {
    files: number
    text: number
    binary: number
    tooLarge: number
    supported: number
  }
  targets: TargetResult[]
  /** Up to N examples per target id, to make failures actionable. */
  examples: Record<string, Example[]>
  /** Extra measurements that are not targets but help read the numbers. */
  notes: string[]
}
