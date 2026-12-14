import { Database } from 'bun:sqlite'
import type { IndexedFileInfo, IndexedSymbolInfo, IndexReader } from './types'

/**
 * Reads a v1 index database (`.agentic/index/symbols.db`) so doctor can record v1 baselines.
 *
 * Usage files mirror what v1's `inspect_symbol references` returns: callers through
 * `call_edges` (by callee id or `callee_name`), files importing the name, and inheritors.
 * Matching is by name, case-insensitive, and v1's "ambiguous name" error is ignored, so the
 * baseline is generous to v1.
 */
export class V1IndexReader implements IndexReader {
  readonly label: string
  private readonly db: Database
  private readonly symbolsByFile = new Map<string, IndexedSymbolInfo[]>()
  private readonly usersByName = new Map<string, Set<string>>()

  constructor(dbPath: string) {
    this.label = `v1 index (${dbPath})`
    this.db = new Database(dbPath, { readonly: true })
    this.loadSymbols()
    this.loadUsages()
  }

  listFiles(): IndexedFileInfo[] {
    const rows = this.db.query('SELECT path, hash FROM files').all() as {
      path: string
      hash: string
    }[]
    return rows.map((row) => ({ ...row, status: 'indexed' as const }))
  }

  symbolsInFile(path: string): IndexedSymbolInfo[] {
    return this.symbolsByFile.get(path) ?? []
  }

  usageFiles(target: { filePath: string; name: string }): Set<string> {
    return new Set(this.usersByName.get(target.name.toLowerCase()))
  }

  /** v1 hashed the decoded text with SHA-256. */
  hashContent(bytes: Uint8Array): string {
    return new Bun.CryptoHasher('sha256')
      .update(new TextDecoder().decode(bytes))
      .digest('hex')
  }

  close(): void {
    this.db.close()
  }

  /** Loads symbols, skipping v1's synthetic `<module>` rows and converting 0-based lines to 1-based. */
  private loadSymbols(): void {
    const rows = this.db
      .query(
        "SELECT file_path, name, line, exported FROM symbols WHERE name != '<module>'",
      )
      .all() as {
      file_path: string
      name: string
      line: number
      exported: number
    }[]
    for (const row of rows) {
      const list = this.symbolsByFile.get(row.file_path) ?? []
      list.push({
        name: row.name,
        line: row.line + 1,
        exported: row.exported === 1,
      })
      this.symbolsByFile.set(row.file_path, list)
    }
  }

  private loadUsages(): void {
    this.loadCallers()
    this.loadImporters()
    this.loadInheritors()
  }

  private addUser(name: string, filePath: string): void {
    const key = name.toLowerCase()
    const set = this.usersByName.get(key) ?? new Set<string>()
    set.add(filePath)
    this.usersByName.set(key, set)
  }

  private loadCallers(): void {
    const rows = this.db
      .query(
        `SELECT cs.callee_name AS calleeName, callee.name AS resolvedName, caller.file_path AS file
           FROM call_edges ce
           JOIN call_sites cs ON cs.id = ce.call_site_id
           JOIN symbols caller ON caller.id = ce.caller_id
           LEFT JOIN symbols callee ON callee.id = ce.callee_id`,
      )
      .all() as {
      calleeName: string
      resolvedName: string | null
      file: string
    }[]
    for (const row of rows) {
      this.addUser(row.calleeName, row.file)
      if (row.resolvedName) this.addUser(row.resolvedName, row.file)
    }
  }

  /** `importedNames` is a JSON array of `Name` or `Name as Alias`. */
  private loadImporters(): void {
    const rows = this.db
      .query('SELECT file_path, importedNames FROM imports')
      .all() as {
      file_path: string
      importedNames: string | null
    }[]
    for (const row of rows) {
      for (const entry of parseJsonArray<string>(row.importedNames)) {
        const name = entry.split(/\s+as\s+/)[0]?.trim()
        if (name) this.addUser(name, row.file_path)
      }
    }
  }

  /** `inheritence` is a JSON array of `{ inherits_from_name }`. */
  private loadInheritors(): void {
    const rows = this.db
      .query(
        "SELECT file_path, inheritence FROM symbols WHERE inheritence LIKE '[{%'",
      )
      .all() as { file_path: string; inheritence: string }[]
    for (const row of rows) {
      for (const entry of parseJsonArray<{ inherits_from_name?: string }>(
        row.inheritence,
      )) {
        if (entry.inherits_from_name)
          this.addUser(entry.inherits_from_name, row.file_path)
      }
    }
  }
}

/** Parses a JSON array column, returning [] for null or malformed values. */
function parseJsonArray<T>(value: string | null): T[] {
  if (!value) return []
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}
