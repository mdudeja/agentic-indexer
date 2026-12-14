import { describe, expect, test } from 'bun:test'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { ExtractResult } from 'src/core/extractor'
import { defaultRegistry, FIRST_CLASS_PACKS } from 'src/languages'

/**
 * Language-pack conformance: every fixture in `tests/languages/fixtures/<language>/` is
 * extracted and compared with `expected.json` in the same folder. Run with `UPDATE_GOLDEN=1`
 * to rewrite the goldens, then review the diff line by line before committing.
 */
const FIXTURES_DIR = join(import.meta.dir, 'fixtures')
const GOLDEN = 'expected.json'
const UPDATE = process.env.UPDATE_GOLDEN === '1'
const registry = defaultRegistry()

/** Compact, reviewable rendering of extraction output: one line per fact. */
export function renderGolden({ facts, warning }: ExtractResult) {
  return {
    warning,
    symbols: facts.symbols.map(
      (s) =>
        `${s.startLine}-${s.endLine} ${s.kind} ${s.qualifiedName}${s.exported ? ' (exported)' : ''} @${s.nameLine}:${s.nameCol} | ${s.signature ?? ''}${s.docstring ? ` | doc: ${s.docstring.replace(/\n/g, '\\n')}` : ''}`,
    ),
    imports: facts.imports.map(
      (i) =>
        `${i.line} ${i.kind} ${i.localName || '-'} <- ${i.importedName ?? '-'} from ${i.sourceModule}`,
    ),
    refs: facts.refs.map(
      (r) =>
        `${r.line}:${r.col} ${r.kind} ${r.qualifier ? `${r.qualifier}.` : ''}${r.name} in ${r.enclosingSymbol ?? '<module>'}`,
    ),
  }
}

const folders = readdirSync(FIXTURES_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)

/** Fixture files of a folder (everything except the golden). */
const fixtureFiles = (folder: string) =>
  readdirSync(join(FIXTURES_DIR, folder))
    .filter((file) => file !== GOLDEN)
    .sort()

describe('language packs', () => {
  test('every pack query compiles against its grammar', async () => {
    expect(await registry.checkAll()).toEqual([])
  })

  test('every first-class pack has at least one fixture', () => {
    const covered = new Set(
      folders.flatMap((folder) =>
        fixtureFiles(folder).map((file) => registry.languageFor(file)),
      ),
    )
    for (const pack of FIRST_CLASS_PACKS) {
      expect({ pack: pack.id, covered: covered.has(pack.id) }).toEqual({
        pack: pack.id,
        covered: true,
      })
    }
  })
})

for (const folder of folders) {
  describe(`${folder} fixtures`, () => {
    const fixturesDir = join(FIXTURES_DIR, folder)
    const goldenPath = join(fixturesDir, GOLDEN)
    const files = fixtureFiles(folder)

    test('match expected.json', async () => {
      const actual: Record<string, ReturnType<typeof renderGolden>> = {}
      for (const file of files) {
        const language = registry.languageFor(file)
        if (!language) throw new Error(`No pack handles fixture ${file}`)
        const text = await Bun.file(join(fixturesDir, file)).text()
        actual[file] = renderGolden(
          await registry.extract(file, text, language),
        )
      }
      if (UPDATE) {
        await Bun.write(goldenPath, `${JSON.stringify(actual, null, 2)}\n`)
        return
      }
      const golden = Bun.file(goldenPath)
      if (!(await golden.exists())) {
        throw new Error(
          `${goldenPath} is missing; run UPDATE_GOLDEN=1 bun test and review it`,
        )
      }
      expect(actual).toEqual(await golden.json())
    })
  })
}
