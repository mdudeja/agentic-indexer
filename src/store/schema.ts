import { col, table, type RowOf } from './table'

/**
 * Store schema. The index is a cache: there are no migrations. When `SCHEMA_VERSION`, the
 * extractor version or the index settings change, the index tables are dropped and rebuilt.
 * Bump `SCHEMA_VERSION` whenever a table below changes.
 */
export const SCHEMA_VERSION = 4

// ---------------------------------------------------------------------------------------------
// Persistent tables: survive index rebuilds.
// ---------------------------------------------------------------------------------------------

export const meta = table('meta', {
  key: col.textKey('key'),
  value: col.text('value'),
})

export const toolUsage = table('tool_usage', {
  id: col.intKey('id'),
  tool: col.text('tool'),
  calledAt: col.int('called_at'),
  durationMs: col.int('duration_ms'),
  responseChars: col.int('response_chars'),
})

/** At most one row: the process currently watching the workspace. */
export const watcher = table(
  'watcher',
  {
    id: col.intKey('id'),
    pid: col.int('pid'),
    startedAt: col.int('started_at'),
    heartbeatAt: col.int('heartbeat_at'),
    /** True once the leader has finished its initial reconcile and is marking every change. */
    ready: col.bool('ready'),
  },
  { constraints: ['CHECK (id = 1)'] },
)

export type SummaryOutcome = 'ok' | 'skip' | 'rejected'

/**
 * Generated summaries, keyed by the hash of the declaration's text (`symbols.content_hash`),
 * so a rebuild or an unrelated edit never pays for regeneration.
 */
export const summaries = table('summaries', {
  contentHash: col.textKey('content_hash'),
  /** Null when the model answered SKIP or its output was rejected. */
  summary: col.nullableText('summary'),
  outcome: col.text<SummaryOutcome>('outcome'),
  model: col.text('model'),
  createdAt: col.int('created_at'),
})

/** Embedding vectors (normalised float32), keyed by the hash of the embedded text and the model. */
export const embeddings = table(
  'embeddings',
  {
    textHash: col.text('text_hash'),
    model: col.text('model'),
    vector: col.blob('vector'),
    createdAt: col.int('created_at'),
  },
  { constraints: ['PRIMARY KEY (text_hash, model)'] },
)

export const PERSISTENT_TABLES = [
  meta,
  toolUsage,
  watcher,
  summaries,
  embeddings,
]

// ---------------------------------------------------------------------------------------------
// Index tables: per-file facts, dropped and rebuilt on a version change.
// ---------------------------------------------------------------------------------------------

export type FileStatus = 'indexed' | 'text_only' | 'parse_error' | 'skipped'

export const files = table('files', {
  path: col.textKey('path'),
  size: col.int('size'),
  mtimeMs: col.real('mtime_ms'),
  hash: col.text('hash'),
  language: col.nullableText('language'),
  status: col.text<FileStatus>('status'),
  error: col.nullableText('error'),
  lineCount: col.int('line_count'),
  indexedAt: col.int('indexed_at'),
})

export const symbols = table(
  'symbols',
  {
    id: col.intKey('id'),
    filePath: col.text('file_path'),
    name: col.text('name'),
    qualifiedName: col.text('qualified_name'),
    kind: col.text('kind'),
    parent: col.nullableText('parent'),
    startLine: col.int('start_line'),
    endLine: col.int('end_line'),
    nameLine: col.int('name_line'),
    nameCol: col.int('name_col'),
    signature: col.nullableText('signature'),
    docstring: col.nullableText('docstring'),
    exported: col.bool('exported'),
    /** Hash of the declaration's text: the key for generated summaries. */
    contentHash: col.text('content_hash'),
  },
  {
    indexes: [
      ['symbols_file', 'file_path'],
      ['symbols_content', 'content_hash'],
      ['symbols_name', 'name'],
      ['symbols_qualified', 'qualified_name'],
    ],
  },
)

export type RefKind =
  'call' | 'new' | 'type' | 'jsx' | 'inherit' | 'env' | 'throw' | 'read'

export const refs = table(
  'refs',
  {
    id: col.intKey('id'),
    filePath: col.text('file_path'),
    name: col.text('name'),
    kind: col.text<RefKind>('kind'),
    qualifier: col.nullableText('qualifier'),
    line: col.int('line'),
    col: col.int('col'),
    enclosingSymbol: col.nullableText('enclosing_symbol'),
  },
  {
    indexes: [
      ['refs_file', 'file_path'],
      ['refs_name', 'name'],
    ],
  },
)

export const imports = table(
  'imports',
  {
    id: col.intKey('id'),
    filePath: col.text('file_path'),
    localName: col.text('local_name'),
    importedName: col.nullableText('imported_name'),
    sourceModule: col.text('source_module'),
    kind: col.text('kind'),
    line: col.int('line'),
  },
  {
    indexes: [
      ['imports_file', 'file_path'],
      ['imports_local', 'local_name'],
      ['imports_imported', 'imported_name'],
    ],
  },
)

/** Paths the watcher leader saw change. `seq` lets a consumer clear exactly the mark it processed. */
export const dirty = table('dirty', {
  path: col.textKey('path'),
  seq: col.int('seq'),
})

/** Full-text index over symbols; `rowid` equals `symbols.id`. */
export const SYMBOLS_FTS_DDL = `CREATE VIRTUAL TABLE symbols_fts USING fts5(
  name_terms, qualified_name, signature, docstring, file_path,
  tokenize = 'unicode61'
)`

export const INDEX_TABLES = [files, symbols, refs, imports, dirty]

/** Table names dropped on rebuild. */
export const INDEX_TABLE_NAMES = [
  'symbols_fts',
  ...INDEX_TABLES.map((t) => t.name),
]

export const PERSISTENT_DDL = PERSISTENT_TABLES.flatMap((t) =>
  t.ddl.map((sql) =>
    sql.replace(/^CREATE (TABLE|INDEX) /, 'CREATE $1 IF NOT EXISTS '),
  ),
)
export const INDEX_DDL = [
  ...INDEX_TABLES.flatMap((t) => t.ddl),
  SYMBOLS_FTS_DDL,
]

export type MetaRow = RowOf<typeof meta>
export type WatcherRow = RowOf<typeof watcher>
export type FileRow = RowOf<typeof files>
export type SymbolRow = RowOf<typeof symbols>
export type RefRow = RowOf<typeof refs>
export type ImportRow = RowOf<typeof imports>
export type DirtyMark = RowOf<typeof dirty>
export type SummaryRow = RowOf<typeof summaries>
export type EmbeddingRow = RowOf<typeof embeddings>

/** Extracted facts for one file, before they get a file path and ids. */
export type SymbolFact = Omit<SymbolRow, 'id' | 'filePath'>
export type RefFact = Omit<RefRow, 'id' | 'filePath'>
export type ImportFact = Omit<ImportRow, 'id' | 'filePath'>
export type FileFacts = {
  symbols: SymbolFact[]
  refs: RefFact[]
  imports: ImportFact[]
}

export const NO_FACTS: FileFacts = { symbols: [], refs: [], imports: [] }
