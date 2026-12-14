/**
 * Minimal table definitions for `bun:sqlite`: one declaration per table yields its DDL, its
 * TypeScript row type, a camelCase select list and an insert statement, so the schema has a
 * single source of truth.
 */

/** A column whose TypeScript value type is `T`. */
export type Column<T> = {
  readonly name: string
  readonly sql: string
  /** Stored as 0/1, read back as a boolean. */
  readonly boolean?: true
  /** Phantom field carrying the value type; never set at runtime. */
  readonly __type?: T
}

/** Column builders. `<T>` narrows text columns to a union of literals. */
export const col = {
  textKey: (name: string): Column<string> => ({
    name,
    sql: 'TEXT PRIMARY KEY',
  }),
  intKey: (name: string): Column<number> => ({
    name,
    sql: 'INTEGER PRIMARY KEY',
  }),
  text: <T extends string = string>(name: string): Column<T> => ({
    name,
    sql: 'TEXT NOT NULL',
  }),
  nullableText: <T extends string = string>(
    name: string,
  ): Column<T | null> => ({
    name,
    sql: 'TEXT',
  }),
  int: (name: string): Column<number> => ({ name, sql: 'INTEGER NOT NULL' }),
  real: (name: string): Column<number> => ({ name, sql: 'REAL NOT NULL' }),
  blob: (name: string): Column<Uint8Array> => ({
    name,
    sql: 'BLOB NOT NULL',
  }),
  bool: (name: string): Column<boolean> => ({
    name,
    sql: 'INTEGER NOT NULL',
    boolean: true,
  }),
}

type Columns = Record<string, Column<unknown>>

/** The row type of a table: camelCase keys, values typed by their columns. */
export type RowOf<T extends { readonly columns: Columns }> = {
  [K in keyof T['columns']]: T['columns'][K] extends Column<infer V> ? V : never
}

export type Table<C extends Columns> = {
  readonly name: string
  readonly columns: C
  /** `CREATE TABLE` plus any extra statements (indexes). */
  readonly ddl: string[]
  /** `snake_col AS camelKey, ...` for SELECT. */
  readonly selectList: string
  /** Single-row INSERT with placeholders in `keys` order. */
  readonly insertSql: string
  readonly keys: (keyof C & string)[]
}

/**
 * Declares a table. `constraints` are appended inside `CREATE TABLE` (e.g. CHECKs);
 * `indexes` are `[name, columnList]` pairs.
 */
export function table<const C extends Columns>(
  name: string,
  columns: C,
  options: { constraints?: string[]; indexes?: [string, string][] } = {},
): Table<C> {
  const keys = Object.keys(columns) as (keyof C & string)[]
  const definitions = [
    ...keys.map((key) => `${columns[key]!.name} ${columns[key]!.sql}`),
    ...(options.constraints ?? []),
  ]
  const indexes = (options.indexes ?? []).map(
    ([indexName, columnList]) =>
      `CREATE INDEX ${indexName} ON ${name} (${columnList})`,
  )
  return {
    name,
    columns,
    keys,
    ddl: [`CREATE TABLE ${name} (${definitions.join(', ')})`, ...indexes],
    selectList: keys.map((key) => `${columns[key]!.name} AS ${key}`).join(', '),
    insertSql: `INSERT INTO ${name} (${keys
      .map((key) => columns[key]!.name)
      .join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
  }
}

/** SQLite values accepted as statement parameters. */
export type SqlValue = string | number | bigint | boolean | null | Uint8Array

/** Converts a row to INSERT parameters in the table's column order. */
export function toParams<C extends Columns>(
  t: Table<C>,
  row: RowOf<{ columns: C }>,
): SqlValue[] {
  return t.keys.map((key) => {
    const value = row[key] as SqlValue | undefined
    if (t.columns[key]!.boolean) return value ? 1 : 0
    return value ?? null
  })
}

/** Converts a row read with `selectList` into the typed row (0/1 → boolean). */
export function fromDb<C extends Columns>(
  t: Table<C>,
  raw: unknown,
): RowOf<{ columns: C }> {
  const row = raw as Record<string, unknown>
  for (const key of t.keys) {
    if (t.columns[key]!.boolean) row[key] = row[key] === 1
  }
  return row as RowOf<{ columns: C }>
}
