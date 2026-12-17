import { afterEach, describe, expect, test } from 'bun:test'
import { parseToolArgs } from 'src/cli/toolCommand'
import { runTool, TOOLS } from 'src/tools'
import { mapTool } from 'src/tools/map'
import { scopeResolver, scopeRoot } from 'src/tools/mapDiagram'
import {
  createSampleProject,
  SAMPLE_FILES,
  type SampleProject,
} from '../helpers/sampleProject'

const FILES = {
  ...SAMPLE_FILES,
  'scripts/build.lua': 'local function build()\n  return 1\nend\n',
}

let p: SampleProject | undefined
afterEach(async () => {
  await p?.cleanup()
  p = undefined
})

describe('map diagrams', () => {
  test('a small scope is drawn file by file, with a note for languages without imports', async () => {
    p = await createSampleProject(FILES)
    const out = await runTool(mapTool, p.tc, { format: 'mermaid' })
    const lines = out.split('\n')
    expect(lines.slice(0, 2)).toEqual(['```mermaid', 'flowchart LR'])
    expect(lines).toContain('  n1["src/app.ts<br/>1 symbol"]:::file')
    expect(lines).toContain('  n3["src/lib/math.ts<br/>7 symbols"]:::file')
    expect(lines).toContain('  n1 ==>|"1"| n3')
    expect(lines).toContain('  n2 ==>|"1"| n3')
    expect(lines).toContain('  class n4 tests')
    expect(out).toContain(
      '---\nNo import information for 1 lua file (basic language support), so they have no edges.',
    )
  })

  test('directories at a depth, and the text overview for several paths', async () => {
    p = await createSampleProject(FILES)
    const out = await runTool(mapTool, p.tc, {
      format: 'mermaid',
      path: ['src'],
      grain: 'directory',
      depth: 1,
    })
    expect(out.split('\n')).toEqual(
      expect.arrayContaining([
        '  n1["src/*<br/>3 files · 3 symbols<br/>entry point"]:::directory',
        '  n2["src/lib/<br/>2 files · 7 symbols<br/>[shared code]"]:::directory',
        '  n1 ==>|"2"| n2',
        '  class n1 entry',
      ]),
    )
    const text = await runTool(mapTool, p.tc, { path: ['src/lib', 'scripts'] })
    expect(text.split('\n')[0]).toBe('3 files under src/lib, scripts')
  })

  test('a zoomed scope shows what it connects to outside; dot pipes into Graphviz', async () => {
    p = await createSampleProject(FILES)
    const out = await runTool(mapTool, p.tc, {
      format: 'dot',
      path: ['src/lib'],
    })
    const lines = out.split('\n')
    expect(lines[0]).toBe('digraph "map" {')
    expect(lines).toContain(
      '  n3 [label="src/\\noutside scope", fillcolor="#f6f8fa", color="#8c959f", fontcolor="#57606a", style="rounded,filled,dashed"];',
    )
    expect(lines).toContain('  n3 -> n2 [penwidth=2, label="1"];')
    expect(lines.at(-1)).toBe('}')
  })

  test('json is the whole graph, untruncated', async () => {
    p = await createSampleProject(FILES)
    const json = JSON.parse(
      await runTool(mapTool, p.tc, { format: 'json', limit: 1 }),
    )
    expect(json).toMatchObject({
      version: 1,
      scopes: [],
      grain: 'file',
      depth: 2,
    })
    expect(json.nodes).toHaveLength(6)
    expect(json.nodes[0]).toEqual({
      id: 'src/app.ts',
      path: 'src/app.ts',
      kind: 'file',
      files: 1,
      symbols: 1,
      role: null,
      entryPoints: [],
      generated: false,
    })
    expect(json.edges).toContainEqual({
      from: 'src/lib/index.ts',
      to: 'src/lib/math.ts',
      imports: 1,
      cycle: false,
    })
    expect(json.notes).toEqual([
      'No import information for 1 lua file (basic language support), so they have no edges.',
    ])
  })

  test('limit caps the drawing and says what was left out', async () => {
    p = await createSampleProject(FILES)
    const out = await runTool(mapTool, p.tc, { format: 'mermaid', limit: 2 })
    expect(out).toContain(
      'Not shown: 4 files (src/lib/math.ts, src/app.test.ts, scripts/build.lua, src/other.ts); narrow "path", lower "depth" or raise "limit".',
    )
  })
})

describe('map roles', () => {
  test('directory roles come from the configuration', async () => {
    p = await createSampleProject(FILES, {
      config: { directory_roles: { 'core math': ['lib'] } },
    })
    const out = await runTool(mapTool, p.tc, {
      format: 'mermaid',
      path: ['src'],
      grain: 'directory',
      depth: 1,
    })
    expect(out).toContain('src/lib/<br/>2 files · 7 symbols<br/>[core math]')
    const text = await runTool(mapTool, p.tc, {})
    expect(text).toContain('[core math]')
  })
})

describe('map links', () => {
  test('min_imports leaves out weaker links and says so', async () => {
    p = await createSampleProject(FILES)
    const out = await runTool(mapTool, p.tc, {
      format: 'mermaid',
      path: ['src'],
      grain: 'directory',
      depth: 1,
      min_imports: 3,
    })
    expect(out).not.toContain('==>|"2"|')
    expect(out).toContain(
      'Not shown: 1 weaker link (fewer than 3 imports); set "min_imports" to choose.',
    )
  })
})

describe('map scopes', () => {
  test('scope roots of paths and globs', () => {
    expect(scopeRoot('src/core/')).toBe('src/core')
    expect(scopeRoot('src/**/*.ts')).toBe('src')
    expect(scopeRoot('*.ts')).toBe('')
    const scopeOf = scopeResolver(
      ['src/a.ts', 'src/core/b.ts', 'lib/c.ts'],
      ['src', 'src/core', 'src/a.ts'],
    )
    expect(scopeOf('src/core/b.ts')).toBe('src/core')
    expect(scopeOf('src/a.ts')).toBe('src')
    expect(scopeOf('lib/c.ts')).toBeNull()
  })

  test('the CLI takes several paths as positionals or repeated flags', () => {
    const tool = (name: string) => TOOLS.find((t) => t.name === name)!
    expect(
      parseToolArgs(tool('map'), ['src/lib', 'src', '--format', 'json']).input,
    ).toEqual({ path: ['src/lib', 'src'], format: 'json' })
    expect(
      parseToolArgs(tool('map'), ['--path', 'a', '--path', 'b']).input,
    ).toEqual({ path: ['a', 'b'] })
    expect(() => parseToolArgs(tool('search'), ['a', 'b'])).toThrow(
      'search takes one positional argument, got 2',
    )
  })
})
