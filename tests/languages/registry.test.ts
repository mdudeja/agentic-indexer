import { afterEach, describe, expect, test } from 'bun:test'
import { refreshFile } from 'src/core/indexFile'
import { PackRegistry } from 'src/languages'
import type { LanguagePack } from 'src/languages/types'
import { createTempIndex, type TempIndex } from '../helpers/tempIndex'

const fn: LanguagePack = {
  id: 'mini',
  extensions: ['mini'],
  grammar: 'javascript',
  queries: [
    '(function_declaration name: (identifier) @name) @definition.function',
  ],
}

let t: TempIndex | undefined
afterEach(async () => {
  await t?.cleanup()
  t = undefined
})

describe('PackRegistry', () => {
  test('maps extensions to packs case-insensitively', () => {
    const registry = new PackRegistry([fn])
    expect(registry.languageFor('src/a.mini')).toBe('mini')
    expect(registry.languageFor('src/A.MINI')).toBe('mini')
    expect(registry.languageFor('src/a.txt')).toBeNull()
  })

  test('rejects duplicate ids, shared extensions and unknown parents', () => {
    expect(() => new PackRegistry([fn, fn])).toThrow(/Duplicate/)
    expect(() => new PackRegistry([fn, { ...fn, id: 'other' }])).toThrow(
      /claimed by both/,
    )
    expect(
      () =>
        new PackRegistry([{ ...fn, extends: 'nowhere', extensions: ['x'] }]),
    ).toThrow(/Unknown language pack/)
  })

  test('extends concatenates queries parent first and inherits hooks', () => {
    const isExported = () => true
    const registry = new PackRegistry([
      { ...fn, isExported },
      {
        ...fn,
        id: 'child',
        extends: 'mini',
        extensions: ['child'],
        queries: ['; child'],
      },
    ])
    expect(registry.querySource('child')).toBe(`${fn.queries[0]}\n\n; child`)
    expect(registry.resolved('child').isExported).toBe(isExported)
  })

  test('the version changes when any query changes', () => {
    const a = new PackRegistry([fn]).version
    const b = new PackRegistry([{ ...fn, queries: [`${fn.queries[0]} ; x`] }])
      .version
    expect(a).not.toBe(b)
    expect(new PackRegistry([fn]).version).toBe(a)
  })

  test('the version changes when extraction settings or hooks change, but not resolveImport', () => {
    const base = new PackRegistry([fn]).version
    const withScopes = new PackRegistry([{ ...fn, localScopes: ['block'] }])
    const withHook = new PackRegistry([{ ...fn, isExported: () => true }])
    const withResolver = new PackRegistry([
      { ...fn, resolveImport: () => ({ kind: 'external' }) },
    ])
    expect(withScopes.version).not.toBe(base)
    expect(withHook.version).not.toBe(base)
    expect(withResolver.version).toBe(base)
  })

  test('a query that does not compile turns files into visible parse errors', async () => {
    const broken = new PackRegistry([
      { ...fn, queries: ['(no_such_node) @definition.function'] },
    ])
    expect((await broken.checkAll())[0]?.error).toMatch(
      /query for language "mini" failed to compile/,
    )
    t = await createTempIndex(
      { 'a.mini': 'function a() {}\n' },
      { extractor: broken },
    )
    await refreshFile(t.ctx, 'a.mini', null)
    expect(t.ctx.store.getFile('a.mini')).toMatchObject({
      status: 'parse_error',
      error: expect.stringMatching(/failed to compile/),
    })
  })

  test('normalizeSource must keep the text length', async () => {
    const registry = new PackRegistry([
      { ...fn, normalizeSource: (text) => `${text} ` },
    ])
    await expect(
      registry.extract('a.mini', 'function a() {}', 'mini'),
    ).rejects.toThrow(/must keep positions/)
  })

  test('syntax errors are recorded as a warning on an indexed file', async () => {
    const registry = new PackRegistry([fn])
    const result = await registry.extract(
      'a.mini',
      'function ok() {}\nfunction (\n',
      'mini',
    )
    expect(result.facts.symbols.map((s) => s.name)).toEqual(['ok'])
    expect(result.warning).toMatch(/syntax error.*first at 2:/)
  })
})
