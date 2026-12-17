import { afterEach, describe, expect, test } from 'bun:test'
import { parseReadTarget } from 'src/tools/read'
import type { ToolDefinition } from 'src/tools/tool'
import { runTool } from 'src/tools'
import { graphTool } from 'src/tools/graph'
import { mapTool } from 'src/tools/map'
import { outlineTool } from 'src/tools/outline'
import { readTool } from 'src/tools/read'
import { referencesTool } from 'src/tools/references'
import { searchTool } from 'src/tools/search'
import { statusTool } from 'src/tools/status'
import {
  createSampleProject,
  type SampleProject,
} from '../helpers/sampleProject'

let p: SampleProject | undefined
afterEach(async () => {
  await p?.cleanup()
  p = undefined
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(tool: ToolDefinition<any>, input: unknown): Promise<string> {
  p ??= await createSampleProject()
  return runTool(tool, p.tc, input)
}

describe('search', () => {
  test('text hits are grouped by file with the enclosing symbol', async () => {
    const out = await run(searchTool, { query: 'add(', mode: 'text' })
    expect(out).toContain('src/app.ts (1)')
    expect(out).toMatch(/10:\d+ {2}\[main\] {2}return add\(1, 2\)/)
    expect(out).toContain('src/lib/math.ts')
  })

  test('auto mode: identifiers give declarations and word matches; paths give files', async () => {
    const identifier = await run(searchTool, { query: 'Calc' })
    expect(identifier).toContain('Declarations:')
    expect(identifier).toContain('class src/lib/math.ts#Calc (exported)')
    expect(identifier).toContain('Word matches:')
    const path = await run(searchTool, { query: 'lib/math' })
    expect(path.split('\n')[0]).toBe('src/lib/math.ts  (typescript, 21 lines)')
  })

  test('regex mode, path filter, and an empty result', async () => {
    expect(
      await run(searchTool, {
        query: 'export (const|default)',
        mode: 'regex',
        path: 'src/lib',
      }),
    ).toContain('src/lib/math.ts (2)')
    expect(
      await run(searchTool, { query: 'nothing_here_zz', mode: 'text' }),
    ).toMatch(/^No text matches/)
  })

  test('symbol mode ranks declarations', async () => {
    const out = await run(searchTool, { query: 'add', mode: 'symbol' })
    expect(out.split('\n')[0]).toContain('src/lib/math.ts#add (exported)')
    expect(out).toContain('src/other.ts#add')
  })
})

describe('outline', () => {
  test('a file lists declarations with ranges, nested members and signatures', async () => {
    const out = await run(outlineTool, { target: 'src/lib/math.ts' })
    expect(out).toContain(
      'src/lib/math.ts (typescript, 21 lines, 7 declarations)',
    )
    expect(out).toContain(
      '  2-4  export function add  function add(a: number, b: number): number',
    )
    expect(out).toContain('    14-17  method plus  plus(n: number): Calc')
  })

  test('a directory outlines every file, text-only files included, within the budget', async () => {
    const all = await run(outlineTool, { target: 'src' })
    expect(all).toContain('src/app.ts (typescript')
    expect(all).toContain('src/other.ts (typescript')
    const tight = await run(outlineTool, { target: 'src', budget: 50 })
    expect(tight).toMatch(/… \d+ more files not shown/)
    expect(await run(outlineTool, { target: 'README.md' })).toBe(
      'README.md (text only, 3 lines)',
    )
  })
})

describe('read', () => {
  test('target syntax', () => {
    expect(parseReadTarget('src/a.ts:10-40')).toEqual({
      kind: 'range',
      path: 'src/a.ts',
      start: 10,
      end: 40,
    })
    expect(parseReadTarget('src/a.ts:7')).toEqual({
      kind: 'range',
      path: 'src/a.ts',
      start: 7,
      end: null,
    })
    expect(parseReadTarget('src/a.ts#Calc')).toEqual({
      kind: 'symbol',
      query: 'src/a.ts#Calc',
    })
    expect(parseReadTarget('src/a.ts')).toEqual({
      kind: 'file',
      path: 'src/a.ts',
    })
    expect(parseReadTarget('Calc')).toEqual({ kind: 'symbol', query: 'Calc' })
  })

  test('a symbol by handle includes its doc comment; a bare name lists other matches', async () => {
    const byHandle = await run(readTool, { target: 'src/lib/math.ts#add' })
    expect(byHandle).toContain('src/lib/math.ts:1-4 (of 21)')
    expect(byHandle).toContain('1│ /** Adds two numbers. */')
    expect(byHandle).toContain('4│ }')
    const byName = await run(readTool, { target: 'add' })
    expect(byName).toContain('Other matches for "add":')
    expect(byName).toContain('src/other.ts#add')
  })

  test('qualified names without a path, ranges, and truncation', async () => {
    expect(await run(readTool, { target: 'Calc.reset' })).toContain(
      '18│   reset(): Calc {',
    )
    const range = await run(readTool, { target: 'src/app.ts:6-7' })
    expect(range).toBe(
      'src/app.ts:6-7 (of 11)\n6│ export function main(): number {\n7│   const calc = new Calc()',
    )
    const cut = await run(readTool, { target: 'src/lib/math.ts', max_lines: 3 })
    expect(cut).toContain('… 18 more lines; continue with src/lib/math.ts:4-21')
    expect(await run(readTool, { target: 'src/missing.ts' })).toContain(
      'does not exist',
    )
  })
})

describe('references', () => {
  test('groups usages by confidence and lists importers and text mentions', async () => {
    const out = await run(referencesTool, { target: 'src/lib/math.ts#add' })
    expect(out).toContain('Definition: function src/lib/math.ts#add (exported)')
    expect(out).toContain('Same file: 1')
    expect(out).toContain(
      'Imported (linked through an import that resolves to the definition): 1',
    )
    expect(out).toMatch(
      /src\/app\.ts:10 {2}call \[main\] {2}return add\(1, 2\)/,
    )
    expect(out).toContain(
      'Same name, not linked (may be a different symbol): 1',
    )
    expect(out).toContain('Imported by 2 files: src/app.ts, src/lib/index.ts')
    expect(out).toContain('Text mentions, not linked')
    expect(out).toContain('README.md:3')
  })

  test('ambiguous names say which symbol was chosen; unknown names suggest search', async () => {
    expect(await run(referencesTool, { target: 'add' })).toContain(
      'Also named "add" (pass a handle to choose): src/other.ts#add',
    )
    expect(await run(referencesTool, { target: 'nope_zz' })).toContain(
      'No symbol matches',
    )
  })
})

describe('graph', () => {
  test('callees and callers with link kinds; unresolved calls are counted', async () => {
    const out = await run(graphTool, { target: 'src/app.ts#main' })
    expect(out).toContain('→ src/lib/math.ts#Calc  (imported)')
    expect(out).toContain('→ readFileSync  (external)')
    expect(out).toContain('(+1 unresolved calls on local values not shown')
    expect(out).toContain(
      '← src/app.test.ts (module level)  at src/app.test.ts:3  [imported]',
    )
    const all = await run(graphTool, {
      target: 'src/app.ts#main',
      include_unresolved: true,
      direction: 'callees',
    })
    expect(all).toContain('→ calc.plus  (unresolved)')
    expect(all).not.toContain('Called by')
  })

  test('impact lists dependent files by level and the tests among them', async () => {
    const out = await run(graphTool, {
      target: 'src/lib/math.ts',
      mode: 'impact',
      depth: 3,
    })
    expect(out).toContain('File src/lib/math.ts')
    expect(out).toContain('  1  src/app.ts')
    expect(out).toContain('  2  src/app.test.ts  (test)')
    expect(out).toContain('Tests to run: src/app.test.ts')
  })
})

describe('map and status', () => {
  test('map shows languages, directories, entry points and top symbols', async () => {
    const out = await run(mapTool, {})
    expect(out).toContain('typescript: 5')
    expect(out).toMatch(/ {2}src\/ {2}5 files, \d+ symbols, typescript/)
    expect(out).toContain('src/lib/index.ts')
    expect(out).toContain('function src/lib/math.ts#add')
  })

  test('status reports counts, watcher and problems; doctor on demand', async () => {
    const out = await run(statusTool, {})
    expect(out).toContain('Files: 7 (5 indexed, 2 text_only)')
    expect(out).toContain('Watcher: none')
    const withDoctor = await run(statusTool, { doctor: true })
    expect(withDoctor).toContain('Exported-declaration recall')
  })
})

describe('runTool', () => {
  test('status counts recent tool calls by tool', async () => {
    p = await createSampleProject()
    const first = await runTool(statusTool, p.tc, {})
    expect(first).toContain('Tool calls (last 7 days): 0\n')
    await runTool(searchTool, p.tc, { query: 'add' })
    await runTool(searchTool, p.tc, { query: 'mul' })
    await runTool(referencesTool, p.tc, { target: 'add' })
    const out = await runTool(statusTool, p.tc, {})
    expect(out).toContain(
      'Tool calls (last 7 days): 4 (search 2, references 1, status 1)',
    )
  })

  test('answers reflect edits made since the last call, and usage is recorded', async () => {
    p = await createSampleProject()
    await p.write(
      'src/new.ts',
      "import { add } from './lib/math'\nexport const z = add(3, 4)\n",
    )
    const out = await runTool(referencesTool, p.tc, {
      target: 'src/lib/math.ts#add',
    })
    expect(out).toContain('src/new.ts:2')
    expect(p.ctx.store.toolUsageCount()).toBe(1)
  })

  test('a file that parsed with errors gets a trust footer', async () => {
    p = await createSampleProject()
    await p.write(
      'src/broken.ts',
      'export function ok() {}\nexport function (\n',
    )
    const out = await runTool(outlineTool, p.tc, { target: 'src/broken.ts' })
    expect(out).toMatch(
      /---\nsrc\/broken\.ts: 1 syntax error, first at 2:\d+; symbols near the error may be missing\./,
    )
  })

  test('invalid input is rejected', async () => {
    p = await createSampleProject()
    await expect(runTool(searchTool, p.tc, { query: '' })).rejects.toThrow()
  })
})
