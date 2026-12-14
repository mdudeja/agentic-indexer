import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { IndexStore, type IndexVersions } from 'src/store/IndexStore'
import { splitIdentifier, toFtsQuery } from 'src/store/fts'
import * as schema from 'src/store/schema'
import type { FileFacts, FileRow } from 'src/store/schema'
import {
  col,
  fromDb,
  table,
  toParams,
  type Column,
  type RowOf,
  type Table,
} from 'src/store/table'

const VERSIONS: IndexVersions = {
  extractorVersion: 'x/1',
  settingsFingerprint: 's',
}

let dir: string | undefined
const stores: IndexStore[] = []
afterEach(async () => {
  for (const store of stores.splice(0)) store.close()
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = undefined
})

async function openTemp(versions = VERSIONS): Promise<IndexStore> {
  dir ??= await mkdtemp(join(tmpdir(), 'idxr-store-'))
  const store = IndexStore.open(join(dir, 'index.db'), versions)
  stores.push(store)
  return store
}

const fileRow = (path: string, hash = 'h'): FileRow => ({
  path,
  size: 1,
  mtimeMs: 1,
  hash,
  language: 'ts',
  status: 'indexed',
  error: null,
  lineCount: 1,
  indexedAt: 1,
})

const facts = (...names: string[]): FileFacts => ({
  symbols: names.map((name, i) => ({
    name,
    qualifiedName: name,
    kind: 'function',
    parent: null,
    startLine: i + 1,
    endLine: i + 1,
    nameLine: i + 1,
    nameCol: 1,
    signature: `function ${name}()`,
    docstring: null,
    exported: true,
    contentHash: `hash-${name}`,
  })),
  refs: names.map((name) => ({
    name: `call_${name}`,
    kind: 'call' as const,
    qualifier: null,
    line: 1,
    col: 1,
    enclosingSymbol: name,
  })),
  imports: [
    {
      localName: 'dep',
      importedName: 'default',
      sourceModule: './dep',
      kind: 'default',
      line: 1,
    },
  ],
})

describe('table definitions', () => {
  test('generate DDL, a camelCase select list and an insert statement from one declaration', () => {
    const t = table(
      'things',
      {
        id: col.intKey('id'),
        fullName: col.text('full_name'),
        note: col.nullableText('note'),
        active: col.bool('active'),
      },
      {
        constraints: ['CHECK (id > 0)'],
        indexes: [['things_name', 'full_name']],
      },
    )
    expect(t.ddl).toEqual([
      'CREATE TABLE things (id INTEGER PRIMARY KEY, full_name TEXT NOT NULL, note TEXT, active INTEGER NOT NULL, CHECK (id > 0))',
      'CREATE INDEX things_name ON things (full_name)',
    ])
    expect(t.selectList).toBe(
      'id AS id, full_name AS fullName, note AS note, active AS active',
    )
    expect(t.insertSql).toBe(
      'INSERT INTO things (id, full_name, note, active) VALUES (?, ?, ?, ?)',
    )
  })

  test('every store table round-trips a row unchanged, booleans included', () => {
    const db = new Database(':memory:', { strict: true })
    for (const ddl of [...schema.PERSISTENT_DDL, ...schema.INDEX_DDL])
      db.run(ddl)
    const roundTrip = <C extends Record<string, Column<unknown>>>(
      t: Table<C>,
      row: RowOf<{ columns: C }>,
    ) => {
      db.query(t.insertSql).run(...toParams(t, row))
      const read = db.query(`SELECT ${t.selectList} FROM ${t.name}`).get()
      expect({ table: t.name, row: fromDb(t, read) }).toEqual({
        table: t.name,
        row,
      })
    }
    roundTrip(schema.meta, { key: 'k', value: 'v' })
    roundTrip(schema.toolUsage, {
      id: 1,
      tool: 'search',
      calledAt: 2,
      durationMs: 3,
      responseChars: 4,
    })
    roundTrip(schema.watcher, {
      id: 1,
      pid: 42,
      startedAt: 1,
      heartbeatAt: 2,
      ready: true,
    })
    roundTrip(schema.files, fileRow('a.ts'))
    roundTrip(schema.symbols, {
      ...facts('a').symbols[0]!,
      id: 7,
      filePath: 'a.ts',
    })
    roundTrip(schema.refs, { ...facts('a').refs[0]!, id: 8, filePath: 'a.ts' })
    roundTrip(schema.imports, {
      ...facts('a').imports[0]!,
      id: 9,
      filePath: 'a.ts',
    })
    roundTrip(schema.dirty, { path: 'a.ts', seq: 3 })
    roundTrip(schema.summaries, {
      contentHash: 'c',
      summary: null,
      outcome: 'skip',
      model: 'm',
      createdAt: 1,
    })
    roundTrip(schema.embeddings, {
      textHash: 't',
      model: 'm',
      vector: new Uint8Array([1, 2, 3, 4]),
      createdAt: 1,
    })
  })
})

describe('IndexStore', () => {
  test('replaceFile replaces all rows of a file atomically, and empty facts clear them', async () => {
    const store = await openTemp()
    store.replaceFile(fileRow('a.ts', 'h1'), facts('one', 'two'))
    store.replaceFile(fileRow('b.ts'), facts('other'))
    store.replaceFile(fileRow('a.ts', 'h2'), facts('three'))

    expect(store.getFile('a.ts')?.hash).toBe('h2')
    expect(store.symbolsInFile('a.ts').map((s) => s.name)).toEqual(['three'])
    expect(store.refsInFile('a.ts').map((r) => r.name)).toEqual(['call_three'])
    expect(store.importsInFile('a.ts')).toHaveLength(1)
    expect(store.symbolsInFile('b.ts').map((s) => s.name)).toEqual(['other'])

    store.replaceFile(fileRow('a.ts', 'h3'), schema.NO_FACTS)
    expect(store.symbolsInFile('a.ts')).toEqual([])
    expect(store.refsInFile('a.ts')).toEqual([])
    expect(store.searchSymbols('three')).toEqual([])
  })

  test('removeFiles drops the file and its facts, including FTS rows', async () => {
    const store = await openTemp()
    store.replaceFile(fileRow('a.ts'), facts('getUserName'))
    store.removeFiles(['a.ts'])
    expect(store.getFile('a.ts')).toBeNull()
    expect(store.symbolsInFile('a.ts')).toEqual([])
    expect(store.searchSymbols('user')).toEqual([])
  })

  test('a failing write leaves the previous rows intact', async () => {
    const store = await openTemp()
    store.replaceFile(fileRow('a.ts', 'h1'), facts('kept'))
    const broken = facts('x')
    broken.symbols[0] = {
      ...broken.symbols[0]!,
      name: null as unknown as string,
    }
    expect(() => store.replaceFile(fileRow('a.ts', 'h2'), broken)).toThrow()
    expect(store.getFile('a.ts')?.hash).toBe('h1')
    expect(store.symbolsInFile('a.ts').map((s) => s.name)).toEqual(['kept'])
  })

  test('symbol search matches split identifier words and ranks results', async () => {
    const store = await openTemp()
    store.replaceFile(
      fileRow('a.ts'),
      facts('getUserName', 'parseHTTPHeader', 'userCount'),
    )
    expect(store.searchSymbols('user name').map((s) => s.name)).toEqual([
      'getUserName',
    ])
    expect(store.searchSymbols('http').map((s) => s.name)).toEqual([
      'parseHTTPHeader',
    ])
    expect(store.searchSymbols('getUserName')[0]?.name).toBe('getUserName')
    expect(
      store
        .searchSymbols('user')
        .map((s) => s.name)
        .sort(),
    ).toEqual(['getUserName', 'userCount'])
  })

  test('filesUnder and filesReferencingName', async () => {
    const store = await openTemp()
    store.replaceFile(fileRow('src/a.ts'), facts('a'))
    store.replaceFile(fileRow('src/sub/b.ts'), facts('b'))
    store.replaceFile(fileRow('srcx/c.ts'), facts('c'))
    expect(store.filesUnder('src').sort()).toEqual(['src/a.ts', 'src/sub/b.ts'])
    expect(store.filesReferencingName('call_b')).toEqual(
      new Set(['src/sub/b.ts']),
    )
    expect(store.filesReferencingName('dep').size).toBe(3)
  })

  test('reopening with the same versions keeps the index; a version change rebuilds it but keeps tool_usage', async () => {
    const first = await openTemp()
    first.replaceFile(fileRow('a.ts'), facts('a'))
    first.recordToolUsage({
      tool: 'search',
      calledAt: 1,
      durationMs: 2,
      responseChars: 3,
    })
    first.markDirty(['a.ts'])
    first.close()
    stores.splice(0)

    const same = await openTemp()
    expect(same.rebuilt).toBe(false)
    expect(same.getFile('a.ts')).not.toBeNull()
    same.close()
    stores.splice(0)

    const changed = await openTemp({ ...VERSIONS, extractorVersion: 'x/2' })
    expect(changed.rebuilt).toBe(true)
    expect(changed.listFiles()).toEqual([])
    expect(changed.listDirty()).toEqual([])
    expect(changed.toolUsageCount()).toBe(1)
  })

  test('dirty marks: re-marking bumps seq, clearing a stale mark keeps the new one', async () => {
    const store = await openTemp()
    store.markDirty(['a.ts', 'b.ts'])
    const taken = store.listDirty()
    store.markDirty(['a.ts'])
    store.clearDirty(taken)
    expect(store.listDirty().map((m) => m.path)).toEqual(['a.ts'])
  })

  test('leadership: one leader; dead or silent leaders are replaced; a replaced leader loses its heartbeat', async () => {
    const store = await openTemp()
    const alive = (pids: number[]) => (pid: number) => pids.includes(pid)
    expect(store.tryAcquireLeader(1, 1000, 500, alive([1, 2]))).toBe(true)
    expect(store.tryAcquireLeader(2, 1100, 500, alive([1, 2]))).toBe(false)
    expect(store.heartbeat(1, 1200)).toBe(true)

    // Process 1 dies.
    expect(store.tryAcquireLeader(2, 1300, 500, alive([2]))).toBe(true)
    expect(store.heartbeat(1, 1400)).toBe(false)
    expect(store.getLeader()?.pid).toBe(2)

    // Process 2 is alive but silent for longer than staleMs (e.g. pid reused).
    expect(store.tryAcquireLeader(3, 2000, 500, alive([2, 3]))).toBe(true)
    store.setLeaderReady(3, true)
    expect(store.getLeader()).toMatchObject({ pid: 3, ready: true })
    store.releaseLeader(3)
    expect(store.getLeader()).toBeNull()
  })
})

describe('fts helpers', () => {
  test('splitIdentifier handles camel, Pascal, acronyms, snake and digits', () => {
    expect(splitIdentifier('getHTTPServer_v2')).toEqual([
      'get',
      'http',
      'server',
      'v',
      '2',
    ])
    expect(splitIdentifier('MAX_SIZE')).toEqual(['max', 'size'])
  })

  test('toFtsQuery quotes words as prefixes and ignores punctuation', () => {
    expect(toFtsQuery('user "name"')).toBe('"user"* "name"*')
    expect(toFtsQuery('  ')).toBeNull()
  })
})
