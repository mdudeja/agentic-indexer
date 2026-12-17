import { afterEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { defaultRegistry } from 'src/languages'
import { createToolContext, runTool } from 'src/tools'
import { changesTool } from 'src/tools/changes'
import type { ChangesJson } from 'src/tools/changesFormat'
import {
  createSampleProject,
  type SampleProject,
} from '../helpers/sampleProject'
import { createTempIndex } from '../helpers/tempIndex'
import { commitAll } from '../helpers/tempWorkspace'

let p: SampleProject | undefined
afterEach(async () => {
  await p?.cleanup()
  p = undefined
})

/**
 * The sample project, committed, then: `add` gains a parameter (a signature change), its
 * caller `main` changes, a test for math is added, and the README is touched.
 */
async function editedProject(): Promise<SampleProject> {
  const project = await createSampleProject()
  await commitAll(project.root, 'base')
  const edit = async (path: string, from: string, to: string) => {
    const text = await Bun.file(join(project.root, path)).text()
    await project.write(path, text.replace(from, to))
  }
  await edit(
    'src/lib/math.ts',
    'add(a: number, b: number): number {\n  return a + b',
    'add(a: number, b: number, c = 0): number {\n  return a + b + c',
  )
  await edit('src/app.ts', 'add(1, 2)', 'add(1, 2, 3)')
  await project.write(
    'src/lib/math.test.ts',
    "import { add } from './math'\n\nadd(1, 2)\n",
  )
  await project.write('README.md', '# Sample\n\nChanged.\n')
  return project
}

describe('changes', () => {
  test('reading order puts the changed dependency first, with its new test', async () => {
    p = await editedProject()
    const out = await runTool(changesTool, p.tc, {})
    const lines = out.split('\n')
    expect(lines[0]).toMatch(
      /^Changes since HEAD \([0-9a-f]{7}\): 4 files \(3 connected, 1 other, 0 removed\)\. Start at 1; each file is followed by what uses it\.$/,
    )
    expect(lines.slice(1, 4)).toEqual([
      '1. src/lib/math.ts  M  ~add (signature)   ← used by 2',
      '     test: src/lib/math.test.ts  A  (no declaration changes)',
      '2. src/app.ts  M  ~main   ← uses 1',
    ])
    expect(out).toContain(
      'Other (no link to another changed file):\n  README.md  M  (no declaration changes)',
    )
    expect(out).toContain('Tests to run: src/app.test.ts, src/lib/math.test.ts')
  })

  test('entry-first starts with the file that uses the others', async () => {
    p = await editedProject()
    const out = await runTool(changesTool, p.tc, {
      direction: 'entry-first',
    })
    expect(out).toContain('1. src/app.ts  M  ~main')
    expect(out).toContain('2. src/lib/math.ts  M  ~add (signature)')
  })

  test('mermaid draws the same numbers, edges and classes, with escaped labels', async () => {
    p = await editedProject()
    const out = await runTool(changesTool, p.tc, { format: 'mermaid' })
    const lines = out.split('\n')
    expect(lines.slice(0, 2)).toEqual(['```mermaid', 'flowchart LR'])
    expect(lines).toContain('  n1["1 · src/lib/math.ts<br/>~add"]:::modified')
    expect(lines).toContain('  n2["src/lib/math.test.ts"]:::added')
    expect(lines).toContain('  n3["2 · src/app.ts<br/>~main"]:::modified')
    expect(lines).toContain('  n4["README.md"]:::modified')
    expect(lines).toContain('  n2 -.->|"tests"| n1')
    expect(lines).toContain('  n3 ==>|"add"| n1')
    expect(lines.at(-1)).toBe('```')
    // Every label is quoted and free of characters that would end it.
    for (const label of out.matchAll(/\["([^"]*)"\]/g))
      expect(label[1]!.replace(/<br\/>/g, '')).not.toMatch(/[<>"]/)
  })

  test('dot draws the same graph for Graphviz, unfenced', async () => {
    p = await editedProject()
    const out = await runTool(changesTool, p.tc, { format: 'dot' })
    const lines = out.split('\n')
    expect(lines[0]).toBe('digraph "changes" {')
    expect(lines.at(-1)).toBe('}')
    expect(lines).toContain(
      '  n1 [label="1 · src/lib/math.ts\\n~add", fillcolor="#ddf4ff", color="#0969da", fontcolor="#1f2328"];',
    )
    expect(lines).toContain('  n2 -> n1 [style=dotted, label="tests"];')
    expect(lines).toContain('  n3 -> n1 [penwidth=2, label="add"];')
    expect(out).not.toContain('cluster')
    expect(out).not.toContain('```')
  })

  test('json has the documented shape', async () => {
    p = await editedProject()
    const json = JSON.parse(
      await runTool(changesTool, p.tc, { format: 'json' }),
    ) as ChangesJson
    expect(json.version).toBe(1)
    expect(json.since).toBe('HEAD')
    expect(json.revision).toMatch(/^[0-9a-f]{40}$/)
    expect(json.files.map((f) => [f.order, f.path, f.testOf])).toEqual([
      [1, 'src/lib/math.ts', undefined],
      [1, 'src/lib/math.test.ts', 'src/lib/math.ts'],
      [2, 'src/app.ts', undefined],
    ])
    const math = json.files[0]!
    expect(math).toMatchObject({
      status: 'modified',
      generated: false,
      test: false,
      symbols: [
        {
          handle: 'src/lib/math.ts#add',
          kind: 'function',
          change: 'signature',
          line: 2,
        },
      ],
      tests: ['src/lib/math.test.ts'],
    })
    expect(math.usedBy).toContainEqual({
      path: 'src/app.ts',
      symbols: ['add'],
      weight: 1,
      kind: 'symbol',
    })
    expect(json.other.map((f) => f.path)).toEqual(['README.md'])
    expect(json.removed).toEqual([])
    expect(json.testsToRun).toEqual(['src/app.test.ts', 'src/lib/math.test.ts'])
  })

  test('deleted files are listed with their removed declarations; path narrows the changes', async () => {
    p = await createSampleProject()
    await commitAll(p.root, 'base')
    await p.remove('src/other.ts')
    const out = await runTool(changesTool, p.tc, {})
    expect(out).toContain('Removed:\n  src/other.ts  D  -add -value')
    const narrowed = await runTool(changesTool, p.tc, { path: 'docs/' })
    expect(narrowed).toMatch(
      /^No changes since HEAD \([0-9a-f]{7}\) under docs\/\.$/,
    )
  })

  test('outside git the answer explains why there is nothing to show', async () => {
    const index = await createTempIndex(
      { 'a.ts': 'export const a = 1\n' },
      { extractor: defaultRegistry() },
    )
    const tc = createToolContext(index.ctx)
    try {
      expect(await runTool(changesTool, tc, {})).toBe(
        'No changes to show: this workspace is not a git repository.',
      )
    } finally {
      await tc.addons.stop()
      await index.cleanup()
    }
  })
})
