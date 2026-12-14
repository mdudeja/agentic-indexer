import { afterEach, describe, expect, test } from 'bun:test'
import { countLines, refreshFile } from 'src/core/indexFile'
import { createTempIndex, type TempIndex } from '../helpers/tempIndex'

let t: TempIndex | undefined
afterEach(async () => {
  await t?.cleanup()
  t = undefined
})

const refresh = (path: string) =>
  refreshFile(t!.ctx, path, t!.ctx.store.getFile(path))

describe('refreshFile', () => {
  test('records each file status with its facts', async () => {
    t = await createTempIndex(
      {
        'a.ts': 'function load() {\n  fetch(url)\n}\n',
        'notes.md': '# notes\n',
        'bad.ts': 'SYNTAX ERROR here\n',
        'font.woff2': new Uint8Array([1, 0, 2]),
        'big.ts': 'x'.repeat(50),
      },
      { config: { max_file_bytes: 40 } },
    )
    for (const path of ['a.ts', 'notes.md', 'bad.ts', 'font.woff2', 'big.ts']) {
      expect(await refresh(path)).toBe('indexed')
    }
    const { store } = t.ctx
    expect(store.getFile('a.ts')).toMatchObject({
      status: 'indexed',
      language: 'fake',
      lineCount: 3,
    })
    expect(store.symbolsInFile('a.ts').map((s) => s.name)).toEqual(['load'])
    expect(store.refsInFile('a.ts').map((r) => r.name)).toEqual(['fetch'])
    expect(store.getFile('notes.md')).toMatchObject({
      status: 'text_only',
      language: null,
    })
    expect(store.getFile('bad.ts')).toMatchObject({
      status: 'parse_error',
      error: 'unexpected token at 1:1',
    })
    expect(store.getFile('font.woff2')).toMatchObject({
      status: 'skipped',
      error: 'binary',
    })
    expect(store.getFile('big.ts')).toMatchObject({
      status: 'skipped',
      error: 'too_large',
      hash: '',
    })
  })

  test('unchanged stat is trusted; a new mtime with the same content only touches the row', async () => {
    t = await createTempIndex({ 'a.ts': 'function a() {}\n' })
    await refresh('a.ts')
    const firstIndexedAt = t.ctx.store.getFile('a.ts')!.indexedAt
    expect(await refresh('a.ts')).toBe('unchanged')

    await t.age('a.ts', 30)
    expect(await refresh('a.ts')).toBe('touched')
    expect(t.ctx.store.getFile('a.ts')!.indexedAt).toBeGreaterThanOrEqual(
      firstIndexedAt,
    )
    expect(t.ctx.store.symbolsInFile('a.ts')).toHaveLength(1)
  })

  test('a recently modified file is re-hashed even if its stat matches (racy window)', async () => {
    t = await createTempIndex({ 'a.ts': 'function a() {}\n' })
    await t.write('a.ts', 'function b() {}\n')
    await refresh('a.ts')
    // Same size, same mtime, different content: only a hash check can see it.
    const { mtimeMs } = t.ctx.store.getFile('a.ts')!
    await t.write('a.ts', 'function c() {}\n')
    const { utimes } = await import('node:fs/promises')
    await utimes(`${t.root}/a.ts`, new Date(), new Date(mtimeMs))
    expect(await refresh('a.ts')).toBe('indexed')
    expect(t.ctx.store.symbolsInFile('a.ts').map((s) => s.name)).toEqual(['c'])
  })

  test('a deleted file is removed with its facts', async () => {
    t = await createTempIndex({ 'a.ts': 'function a() {}\n' })
    await refresh('a.ts')
    await t.remove('a.ts')
    expect(await refresh('a.ts')).toBe('removed')
    expect(t.ctx.store.getFile('a.ts')).toBeNull()
    expect(t.ctx.store.symbolsInFile('a.ts')).toEqual([])
  })

  test('countLines counts a final unterminated line', () => {
    expect(countLines('')).toBe(0)
    expect(countLines('a')).toBe(1)
    expect(countLines('a\n')).toBe(1)
    expect(countLines('a\nb')).toBe(2)
  })
})
