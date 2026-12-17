import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { nameTerms, toFtsQuery } from './fts'
import {
  dirty,
  embeddings,
  files,
  imports,
  INDEX_DDL,
  INDEX_TABLE_NAMES,
  PERSISTENT_DDL,
  refs,
  SCHEMA_VERSION,
  summaries,
  symbols,
  toolUsage,
  watcher,
  type DirtyMark,
  type EmbeddingRow,
  type FileFacts,
  type FileRow,
  type ImportRow,
  type RefRow,
  type SummaryOutcome,
  type SummaryRow,
  type SymbolRow,
  type WatcherRow,
} from './schema'
import {
  fromDb,
  toParams,
  type RowOf,
  type SqlValue,
  type Table,
} from './table'

/** Milliseconds a writer waits for another process's lock before failing. */
const BUSY_TIMEOUT_MS = 10_000

/** Versions that decide whether the stored index is still valid. */
export type IndexVersions = {
  extractorVersion: string
  /** Fingerprint of config settings that change what gets stored, such as the size limit. */
  settingsFingerprint: string
}

export type FileStat = Pick<
  FileRow,
  'path' | 'size' | 'mtimeMs' | 'hash' | 'indexedAt' | 'status'
>

export type SymbolSearchHit = SymbolRow & { rank: number }

export type ToolUsage = Omit<RowOf<typeof toolUsage>, 'id'>

/**
 * The SQLite index for one workspace. All index writes are file-scoped and atomic: a file's
 * rows are replaced in one `BEGIN IMMEDIATE` transaction together with its `files` row.
 * Several processes may open the same store; writes are idempotent.
 *
 * Queries go through `db.query()`, which compiles each SQL string once and caches it.
 */
export class IndexStore {
  /** True when opening the store dropped and recreated the index tables. */
  readonly rebuilt: boolean

  private constructor(
    readonly db: Database,
    versions: IndexVersions,
  ) {
    this.rebuilt = this.prepareSchema(versions)
  }

  /** Opens (creating if needed) the store at `path`, rebuilding the index tables if versions changed. */
  static open(path: string, versions: IndexVersions): IndexStore {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    const db = new Database(path, { create: true, strict: true })
    db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`)
    enableWal(db)
    db.run('PRAGMA synchronous = NORMAL')
    return new IndexStore(db, versions)
  }

  close(): void {
    this.db.close()
  }

  /** Runs `fn` in a `BEGIN IMMEDIATE` transaction, so the write lock is taken up front. */
  private write<T>(fn: () => T): T {
    return this.db.transaction(fn).immediate()
  }

  /** Selects typed rows of `t`; `rest` is the SQL after `FROM <table>`. */
  private select<C extends Table<any>>(
    t: C,
    rest = '',
    ...params: SqlValue[]
  ): RowOf<C>[] {
    return this.db
      .query(`SELECT ${t.selectList} FROM ${t.name} ${rest}`)
      .all(...params)
      .map((row) => fromDb(t, row) as RowOf<C>)
  }

  private insert<C extends Table<any>>(t: C, row: RowOf<C>): void {
    this.db.query(t.insertSql).run(...toParams(t, row))
  }

  // -------------------------------------------------------------------------------------------
  // Schema and meta
  // -------------------------------------------------------------------------------------------

  /** Creates missing tables and drops/recreates the index tables when a version differs. */
  private prepareSchema(versions: IndexVersions): boolean {
    return this.write(() => {
      for (const ddl of PERSISTENT_DDL) this.db.run(ddl)
      const expected: Record<string, string> = {
        schema_version: String(SCHEMA_VERSION),
        extractor_version: versions.extractorVersion,
        settings_fingerprint: versions.settingsFingerprint,
      }
      const hasIndexTables = this.tableExists(files.name)
      const stale = Object.entries(expected).some(
        ([key, value]) => this.getMeta(key) !== value,
      )
      if (hasIndexTables && !stale) return false
      for (const name of INDEX_TABLE_NAMES)
        this.db.run(`DROP TABLE IF EXISTS ${name}`)
      for (const ddl of INDEX_DDL) this.db.run(ddl)
      for (const [key, value] of Object.entries(expected))
        this.setMeta(key, value)
      return hasIndexTables
    })
  }

  private tableExists(name: string): boolean {
    return Boolean(
      this.db
        .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(name),
    )
  }

  getMeta(key: string): string | null {
    const row = this.db
      .query('SELECT value FROM meta WHERE key = ?')
      .get(key) as { value: string } | null
    return row?.value ?? null
  }

  setMeta(key: string, value: string): void {
    this.db
      .query(
        'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value)
  }

  recordToolUsage(usage: ToolUsage): void {
    this.db
      .query(
        'INSERT INTO tool_usage (tool, called_at, duration_ms, response_chars) VALUES (?, ?, ?, ?)',
      )
      .run(usage.tool, usage.calledAt, usage.durationMs, usage.responseChars)
  }

  /** Calls per tool since `since` (epoch ms), most-called first. */
  toolUsageSince(since: number): { tool: string; calls: number }[] {
    return this.db
      .query(
        'SELECT tool, count(*) AS calls FROM tool_usage WHERE called_at >= ? GROUP BY tool ORDER BY calls DESC, tool',
      )
      .all(since) as { tool: string; calls: number }[]
  }

  toolUsageCount(): number {
    return (
      this.db.query('SELECT count(*) AS n FROM tool_usage').get() as {
        n: number
      }
    ).n
  }

  // -------------------------------------------------------------------------------------------
  // File-scoped writes
  // -------------------------------------------------------------------------------------------

  /** Atomically replaces everything stored for one file: its `files` row and all its facts. */
  replaceFile(file: FileRow, facts: FileFacts): void {
    this.write(() => {
      this.deleteFileRows(file.path)
      this.insert(files, file)
      this.insertSymbols(file.path, facts.symbols)
      for (const ref of facts.refs) {
        this.db
          .query(
            'INSERT INTO refs (file_path, name, kind, qualifier, line, col, enclosing_symbol) VALUES (?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            file.path,
            ref.name,
            ref.kind,
            ref.qualifier,
            ref.line,
            ref.col,
            ref.enclosingSymbol,
          )
      }
      for (const row of facts.imports) {
        this.db
          .query(
            'INSERT INTO imports (file_path, local_name, imported_name, source_module, kind, line) VALUES (?, ?, ?, ?, ?, ?)',
          )
          .run(
            file.path,
            row.localName,
            row.importedName,
            row.sourceModule,
            row.kind,
            row.line,
          )
      }
    })
  }

  /** Records a new size/mtime for a file whose content hash did not change. */
  touchFile(
    path: string,
    size: number,
    mtimeMs: number,
    indexedAt: number,
  ): void {
    this.write(() => {
      this.db
        .query(
          'UPDATE files SET size = ?, mtime_ms = ?, indexed_at = ? WHERE path = ?',
        )
        .run(size, mtimeMs, indexedAt, path)
    })
  }

  /** Removes files and all their facts. */
  removeFiles(paths: string[]): void {
    if (paths.length === 0) return
    this.write(() => {
      for (const path of paths) this.deleteFileRows(path)
    })
  }

  /** Inserts symbols with ids assigned here, so the FTS rows can share them. Must run inside a write transaction. */
  private insertSymbols(filePath: string, facts: FileFacts['symbols']): void {
    if (facts.length === 0) return
    const { maxId } = this.db
      .query('SELECT coalesce(max(id), 0) AS maxId FROM symbols')
      .get() as { maxId: number }
    facts.forEach((fact, index) => {
      const row: SymbolRow = { ...fact, id: maxId + 1 + index, filePath }
      this.insert(symbols, row)
      this.db
        .query(
          'INSERT INTO symbols_fts (rowid, name_terms, qualified_name, signature, docstring, file_path) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(
          row.id,
          nameTerms(row.name),
          row.qualifiedName,
          row.signature ?? '',
          row.docstring ?? this.summaryOf(row.contentHash) ?? '',
          filePath,
        )
    })
  }

  /** Deletes one file's rows from every index table. Must run inside a write transaction. */
  private deleteFileRows(path: string): void {
    this.db
      .query(
        'DELETE FROM symbols_fts WHERE rowid IN (SELECT id FROM symbols WHERE file_path = ?)',
      )
      .run(path)
    this.db.query('DELETE FROM symbols WHERE file_path = ?').run(path)
    this.db.query('DELETE FROM refs WHERE file_path = ?').run(path)
    this.db.query('DELETE FROM imports WHERE file_path = ?').run(path)
    this.db.query('DELETE FROM files WHERE path = ?').run(path)
  }

  // -------------------------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------------------------

  getFile(path: string): FileRow | null {
    return this.select(files, 'WHERE path = ?', path)[0] ?? null
  }

  listFiles(): FileRow[] {
    return this.select(files, 'ORDER BY path')
  }

  /** The fields freshness needs for every indexed file, keyed by path. */
  fileStats(): Map<string, FileStat> {
    const rows = this.db
      .query(
        'SELECT path, size, mtime_ms AS mtimeMs, hash, indexed_at AS indexedAt, status FROM files',
      )
      .all() as FileStat[]
    return new Map(rows.map((row) => [row.path, row]))
  }

  /** Indexed paths under a directory (`dir/` prefix). */
  filesUnder(dir: string): string[] {
    const prefix = dir.endsWith('/') ? dir : `${dir}/`
    const rows = this.db
      .query(
        'SELECT path FROM files WHERE substr(path, 1, ?) = ? ORDER BY path',
      )
      .all(prefix.length, prefix) as { path: string }[]
    return rows.map((row) => row.path)
  }

  symbolsInFile(path: string): SymbolRow[] {
    return this.select(
      symbols,
      'WHERE file_path = ? ORDER BY start_line, id',
      path,
    )
  }

  refsInFile(path: string): RefRow[] {
    return this.select(refs, 'WHERE file_path = ? ORDER BY line, col', path)
  }

  importsInFile(path: string): ImportRow[] {
    return this.select(imports, 'WHERE file_path = ? ORDER BY line, id', path)
  }

  symbolsByName(name: string): SymbolRow[] {
    return this.select(
      symbols,
      'WHERE name = ? ORDER BY file_path, start_line',
      name,
    )
  }

  /** Symbols with this qualified name, optionally in one file. */
  symbolsByQualifiedName(qualifiedName: string, path?: string): SymbolRow[] {
    if (path)
      return this.select(
        symbols,
        'WHERE qualified_name = ? AND file_path = ? ORDER BY start_line',
        qualifiedName,
        path,
      )
    return this.select(
      symbols,
      'WHERE qualified_name = ? ORDER BY file_path, start_line',
      qualifiedName,
    )
  }

  /** The innermost symbol whose range contains `line`, if any. */
  symbolAt(path: string, line: number): SymbolRow | null {
    return (
      this.select(
        symbols,
        'WHERE file_path = ? AND start_line <= ? AND end_line >= ? ORDER BY start_line DESC, end_line ASC LIMIT 1',
        path,
        line,
        line,
      )[0] ?? null
    )
  }

  refsByName(name: string): RefRow[] {
    return this.select(
      refs,
      'WHERE name = ? ORDER BY file_path, line, col',
      name,
    )
  }

  /** Refs whose innermost enclosing symbol is `qualifiedName` in `path`. */
  refsEnclosedBy(path: string, qualifiedName: string): RefRow[] {
    return this.select(
      refs,
      'WHERE file_path = ? AND enclosing_symbol = ? ORDER BY line, col',
      path,
      qualifiedName,
    )
  }

  importsByImportedName(name: string): ImportRow[] {
    return this.select(
      imports,
      'WHERE imported_name = ? ORDER BY file_path, line',
      name,
    )
  }

  /** Import rows whose source module contains `fragment` (candidates for resolution). */
  importsWithSourceContaining(fragment: string): ImportRow[] {
    return this.select(
      imports,
      'WHERE instr(source_module, ?) > 0 ORDER BY file_path, line',
      fragment,
    )
  }

  /** Number of refs per (name, language of the referencing file). */
  refCountsByNameAndLanguage(): {
    name: string
    language: string
    n: number
  }[] {
    return this.db
      .query(
        `SELECT r.name AS name, f.language AS language, count(*) AS n
           FROM refs r JOIN files f ON f.path = r.file_path
          GROUP BY r.name, f.language`,
      )
      .all() as { name: string; language: string; n: number }[]
  }

  /** Every distinct (importing file, module specifier) pair. */
  importSources(): { filePath: string; sourceModule: string }[] {
    return this.db
      .query(
        'SELECT DISTINCT file_path AS filePath, source_module AS sourceModule FROM imports ORDER BY file_path',
      )
      .all() as { filePath: string; sourceModule: string }[]
  }

  /** All symbols (for map summaries). */
  allSymbols(): SymbolRow[] {
    return this.select(symbols, 'ORDER BY file_path, start_line')
  }

  /** Files whose refs or import bindings use `name`. Raw name matching; query-time resolution lives in `core/resolve.ts`. */
  filesReferencingName(name: string): Set<string> {
    const rows = this.db
      .query(
        `SELECT file_path AS path FROM refs WHERE name = ?1
         UNION
         SELECT file_path FROM imports WHERE imported_name = ?1 OR local_name = ?1`,
      )
      .all(name) as { path: string }[]
    return new Set(rows.map((row) => row.path))
  }

  /** Ranked keyword search over symbol names (split into words), signatures, docstrings and paths. */
  searchSymbols(text: string, limit = 20): SymbolSearchHit[] {
    const query = toFtsQuery(text)
    if (!query) return []
    const columns = symbols.selectList
      .split(', ')
      .map((column) => `s.${column}`)
      .join(', ')
    return this.db
      .query(
        `SELECT ${columns}, bm25(symbols_fts) AS rank
           FROM symbols_fts JOIN symbols s ON s.id = symbols_fts.rowid
          WHERE symbols_fts MATCH ?
          ORDER BY rank
          LIMIT ?`,
      )
      .all(query, limit)
      .map((row) => fromDb(symbols, row) as SymbolSearchHit)
  }

  // -------------------------------------------------------------------------------------------
  // Add-on data (persistent, keyed by content): summaries and embeddings
  // -------------------------------------------------------------------------------------------

  /** Symbols without a doc comment whose content has no stored summary attempt yet. */
  symbolsWithoutSummary(): SymbolRow[] {
    return this.select(
      symbols,
      `WHERE docstring IS NULL
         AND content_hash NOT IN (SELECT content_hash FROM summaries)
       ORDER BY file_path, start_line`,
    )
  }

  /** The stored summary text for a declaration's content, if one was generated. */
  summaryOf(contentHash: string): string | null {
    const row = this.db
      .query('SELECT summary FROM summaries WHERE content_hash = ?')
      .get(contentHash) as { summary: string | null } | null
    return row?.summary ?? null
  }

  /** Stores a summary attempt and makes the summary searchable for symbols with that content. */
  saveSummary(row: SummaryRow): void {
    this.write(() => {
      this.db
        .query(
          `INSERT INTO summaries (content_hash, summary, outcome, model, created_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (content_hash) DO UPDATE SET
             summary = excluded.summary, outcome = excluded.outcome,
             model = excluded.model, created_at = excluded.created_at`,
        )
        .run(...toParams(summaries, row))
      if (row.summary === null) return
      this.db
        .query(
          `UPDATE symbols_fts SET docstring = ?
            WHERE rowid IN (SELECT id FROM symbols WHERE content_hash = ? AND docstring IS NULL)`,
        )
        .run(row.summary, row.contentHash)
    })
  }

  /** Summary rows by outcome, counting only content that is currently indexed. */
  summaryCounts(): Record<SummaryOutcome, number> {
    const rows = this.db
      .query(
        `SELECT outcome, count(*) AS n FROM summaries
          WHERE content_hash IN (SELECT content_hash FROM symbols)
          GROUP BY outcome`,
      )
      .all() as { outcome: SummaryOutcome; n: number }[]
    const counts = { ok: 0, skip: 0, rejected: 0 }
    for (const row of rows) counts[row.outcome] = row.n
    return counts
  }

  /** Text hashes that already have an embedding for `model`. */
  embeddedHashes(model: string): Set<string> {
    const rows = this.db
      .query('SELECT text_hash AS h FROM embeddings WHERE model = ?')
      .all(model) as { h: string }[]
    return new Set(rows.map((row) => row.h))
  }

  /** Every stored vector for `model`. */
  embeddingsFor(model: string): { textHash: string; vector: Float32Array }[] {
    const rows = this.db
      .query(
        'SELECT text_hash AS textHash, vector FROM embeddings WHERE model = ?',
      )
      .all(model) as { textHash: string; vector: Uint8Array }[]
    return rows.map((row) => ({
      textHash: row.textHash,
      vector: new Float32Array(
        row.vector.buffer.slice(
          row.vector.byteOffset,
          row.vector.byteOffset + row.vector.byteLength,
        ),
      ),
    }))
  }

  saveEmbeddings(rows: EmbeddingRow[]): void {
    if (rows.length === 0) return
    this.write(() => {
      for (const row of rows)
        this.db
          .query(
            `INSERT OR REPLACE INTO embeddings (text_hash, model, vector, created_at)
             VALUES (?, ?, ?, ?)`,
          )
          .run(...toParams(embeddings, row))
    })
  }

  /**
   * Deletes summaries whose content is no longer indexed, once they are older than
   * `olderThan` (so switching branches back and forth does not pay for regeneration).
   * Embeddings are pruned by the caller, which knows which texts are current.
   */
  pruneSummaries(olderThan: number): number {
    return this.write(
      () =>
        this.db
          .query(
            `DELETE FROM summaries WHERE created_at < ?
               AND content_hash NOT IN (SELECT content_hash FROM symbols)`,
          )
          .run(olderThan).changes,
    )
  }

  /** Deletes embeddings of `model` older than `olderThan` whose text hash is not in `keep`. */
  pruneEmbeddings(model: string, keep: Set<string>, olderThan: number): number {
    const stale = (
      this.db
        .query(
          'SELECT text_hash AS h FROM embeddings WHERE model = ? AND created_at < ?',
        )
        .all(model, olderThan) as { h: string }[]
    ).filter((row) => !keep.has(row.h))
    this.write(() => {
      for (const row of stale)
        this.db
          .query('DELETE FROM embeddings WHERE text_hash = ? AND model = ?')
          .run(row.h, model)
    })
    return stale.length
  }

  // -------------------------------------------------------------------------------------------
  // Dirty marks (written by the watcher leader, consumed by any process)
  // -------------------------------------------------------------------------------------------

  /** Marks paths as changed. Re-marking a path gives it a higher `seq`. */
  markDirty(paths: string[]): void {
    if (paths.length === 0) return
    this.write(() => {
      for (const path of paths) {
        this.db
          .query(
            `INSERT INTO dirty (path, seq) VALUES (?, (SELECT coalesce(max(seq), 0) + 1 FROM dirty))
             ON CONFLICT (path) DO UPDATE SET seq = excluded.seq`,
          )
          .run(path)
      }
    })
  }

  listDirty(): DirtyMark[] {
    return this.select(dirty, 'ORDER BY seq')
  }

  /** Clears marks that were processed. A mark re-added since (higher seq) stays. */
  clearDirty(marks: DirtyMark[]): void {
    if (marks.length === 0) return
    this.write(() => {
      for (const mark of marks) {
        this.db
          .query('DELETE FROM dirty WHERE path = ? AND seq = ?')
          .run(mark.path, mark.seq)
      }
    })
  }

  // -------------------------------------------------------------------------------------------
  // Watcher leadership
  // -------------------------------------------------------------------------------------------

  getLeader(): WatcherRow | null {
    return this.select(watcher)[0] ?? null
  }

  /**
   * Claims leadership when there is no leader, the leader is this pid, its process is gone,
   * or its heartbeat is older than `staleMs`. Atomic across processes.
   */
  tryAcquireLeader(
    pid: number,
    now: number,
    staleMs: number,
    isAlive: (pid: number) => boolean,
  ): boolean {
    return this.write(() => {
      const current = this.getLeader()
      const vacant =
        !current ||
        current.pid === pid ||
        !isAlive(current.pid) ||
        now - current.heartbeatAt > staleMs
      if (!vacant) return false
      this.db.query('DELETE FROM watcher').run()
      this.insert(watcher, {
        id: 1,
        pid,
        startedAt: now,
        heartbeatAt: now,
        ready: false,
      })
      return true
    })
  }

  /** Refreshes the leader's heartbeat; returns false if `pid` is no longer the leader. */
  heartbeat(pid: number, now: number): boolean {
    return this.write(
      () =>
        this.db
          .query('UPDATE watcher SET heartbeat_at = ? WHERE pid = ?')
          .run(now, pid).changes > 0,
    )
  }

  /** Marks the leader as watching every change (after its initial reconcile). */
  setLeaderReady(pid: number, ready: boolean): void {
    this.write(() => {
      this.db
        .query('UPDATE watcher SET ready = ? WHERE pid = ?')
        .run(ready ? 1 : 0, pid)
    })
  }

  releaseLeader(pid: number): void {
    this.write(() => {
      this.db.query('DELETE FROM watcher WHERE pid = ?').run(pid)
    })
  }
}

/**
 * Switches the database file to WAL. SQLite does not reliably run the busy handler for a
 * journal-mode change, so when several processes create the store at once the switch can fail
 * with SQLITE_BUSY immediately. WAL is a persistent property of the file: the process holding
 * the lock is setting it, and this connection picks it up from the file header on its next
 * transaction, so a busy switch is safe to skip.
 */
function enableWal(db: Database): void {
  try {
    db.run('PRAGMA journal_mode = WAL')
  } catch (error) {
    if (!isBusy(error)) throw error
  }
}

function isBusy(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const code = 'code' in error ? String(error.code) : ''
  return (
    code.startsWith('SQLITE_BUSY') || /database is locked/.test(error.message)
  )
}
