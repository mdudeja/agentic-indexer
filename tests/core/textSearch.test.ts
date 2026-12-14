import { afterEach, describe, expect, test } from 'bun:test'
import { ensureFresh } from 'src/core/freshness'
import {
  parseRipgrepJson,
  searchText,
  setRipgrepPathForTests,
  toRegExp,
} from 'src/core/textSearch'
import { createTempIndex, type TempIndex } from '../helpers/tempIndex'

let t: TempIndex | undefined
afterEach(async () => {
  setRipgrepPathForTests(undefined)
  await t?.cleanup()
  t = undefined
})

const FILES = {
  'a.ts': 'const userId = 1\nconst id = 2\nfunction getId() {}\n',
  'b.md': 'The ID is é→id here\n',
  'logo.png': new Uint8Array([0, 1, 2]),
}

describe('searchText', () => {
  const engines: [string, () => void][] = [
    ['ripgrep', () => setRipgrepPathForTests(undefined)],
    ['in-process', () => setRipgrepPathForTests(null)],
  ]
  for (const [name, select] of engines) {
    test(`${name}: literal, word, case and regex searches agree`, async () => {
      select()
      t = await createTempIndex(FILES)
      await ensureFresh(t.ctx, 'repo')
      const find = async (query: Parameters<typeof searchText>[1]) =>
        (await searchText(t!.ctx, query)).hits.map(
          (h) => `${h.path}:${h.line}:${h.col}`,
        )
      expect(await find({ pattern: 'id', limit: 10 })).toEqual([
        'a.ts:1:11',
        'a.ts:2:7',
        'a.ts:3:13',
        'b.md:1:5',
      ])
      expect(
        await find({
          pattern: 'id',
          word: true,
          caseSensitive: true,
          limit: 10,
        }),
      ).toEqual(['a.ts:2:7', 'b.md:1:13'])
      expect(
        await find({
          pattern: 'get[A-Z]\\w+',
          regex: true,
          caseSensitive: true,
          limit: 10,
        }),
      ).toEqual(['a.ts:3:10'])
      const limited = await searchText(t.ctx, { pattern: 'id', limit: 2 })
      expect(limited.truncated).toBe(true)
      expect(limited.hits).toHaveLength(2)
    })
  }
})

describe('helpers', () => {
  test('toRegExp escapes literals and bounds words', () => {
    expect(toRegExp({ pattern: 'a.b', caseSensitive: true }).test('axb')).toBe(
      false,
    )
    expect(toRegExp({ pattern: 'id', word: true }).test('userId')).toBe(false)
  })

  test('ripgrep byte offsets become character columns', () => {
    const line = JSON.stringify({
      type: 'match',
      data: {
        path: { text: 'x.md' },
        lines: { text: 'é→id\n' },
        line_number: 3,
        submatches: [{ start: 5 }],
      },
    })
    expect(parseRipgrepJson(line)).toEqual([
      { path: 'x.md', line: 3, col: 3, text: 'é→id' },
    ])
  })
})
