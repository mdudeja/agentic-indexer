import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { V1IndexReader } from 'src/core/doctor'

let dir: string
let reader: V1IndexReader

/** Builds a minimal database with the v1 tables and columns the reader uses. */
function createV1Database(path: string): void {
  const db = new Database(path)
  db.run('CREATE TABLE files (path TEXT PRIMARY KEY, hash TEXT NOT NULL)')
  db.run(
    'CREATE TABLE symbols (id TEXT PRIMARY KEY, name TEXT, file_path TEXT, line INTEGER, exported INTEGER, inheritence TEXT)',
  )
  db.run(
    'CREATE TABLE imports (id TEXT PRIMARY KEY, file_path TEXT, importedNames TEXT)',
  )
  db.run('CREATE TABLE call_sites (id TEXT PRIMARY KEY, callee_name TEXT)')
  db.run(
    'CREATE TABLE call_edges (id TEXT PRIMARY KEY, call_site_id TEXT, caller_id TEXT, callee_id TEXT)',
  )
  db.run(
    "INSERT INTO files VALUES ('a.ts', 'h1'), ('b.ts', 'h2'), ('c.ts', 'h3'), ('d.ts', 'h4')",
  )
  db.run(`INSERT INTO symbols VALUES
    ('m', '<module>', 'a.ts', 0, 0, NULL),
    ('s1', 'Base', 'a.ts', 4, 1, NULL),
    ('s2', 'run', 'b.ts', 0, 0, NULL),
    ('s3', 'Child', 'c.ts', 2, 1, '[{"inheritence_type":"extends","inherits_from_name":"Base"}]'),
    ('s4', 'go', 'd.ts', 0, 0, NULL)`)
  db.run(`INSERT INTO imports VALUES ('i1', 'b.ts', '["Base as B","other"]')`)
  db.run("INSERT INTO call_sites VALUES ('cs1', 'alias'), ('cs2', 'base')")
  db.run(
    "INSERT INTO call_edges VALUES ('e1', 'cs1', 's4', 's1'), ('e2', 'cs2', 's2', NULL)",
  )
  db.close()
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'idxr-v1-'))
  createV1Database(join(dir, 'symbols.db'))
  reader = new V1IndexReader(join(dir, 'symbols.db'))
})

afterAll(async () => {
  reader.close()
  await rm(dir, { recursive: true, force: true })
})

describe('V1IndexReader', () => {
  test('lists files as indexed', () => {
    expect(reader.listFiles()).toContainEqual({
      path: 'a.ts',
      hash: 'h1',
      status: 'indexed',
    })
  })

  test('drops <module> rows and converts lines to 1-based', () => {
    expect(reader.symbolsInFile('a.ts')).toEqual([
      { name: 'Base', line: 5, exported: true },
    ])
  })

  test('usage files combine imports (with aliases), inheritors, resolved and name-matched calls', () => {
    const users = reader.usageFiles({ filePath: 'a.ts', name: 'Base' })
    expect([...users].sort()).toEqual(['b.ts', 'c.ts', 'd.ts'])
  })

  test('hashes decoded text with sha256 like v1', () => {
    expect(reader.hashContent(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })
})
