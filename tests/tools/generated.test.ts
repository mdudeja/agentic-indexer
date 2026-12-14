import { afterEach, describe, expect, test } from 'bun:test'
import { ConfigSchema } from 'src/config/schema'
import { isGeneratedPath } from 'src/core/pathClasses'
import { runTool } from 'src/tools'
import { mapTool } from 'src/tools/map'
import { outlineTool } from 'src/tools/outline'
import { readTool } from 'src/tools/read'
import { referencesTool } from 'src/tools/references'
import { searchTool } from 'src/tools/search'
import {
  createSampleProject,
  SAMPLE_FILES,
  type SampleProject,
} from '../helpers/sampleProject'

/**
 * Generated code stays indexed and linked, but is ranked after hand-written code and tagged.
 * `x.gen.ts` has the shortest path and declares its own exported `add`, so without the
 * generated rule it would win every ranking.
 */
const FILES = {
  ...SAMPLE_FILES,
  'x.gen.ts': [
    'export function add(a: number, b: number): number {',
    '  return a + b',
    '}',
    "import { main } from './src/app'",
    'export const fromGenerated = main()',
    '',
  ].join('\n'),
}

let p: SampleProject | undefined
afterEach(async () => {
  await p?.cleanup()
  p = undefined
})

async function project(): Promise<SampleProject> {
  p = await createSampleProject(FILES)
  return p
}

describe('generated code', () => {
  test('default patterns cover common generator outputs, not ordinary files', () => {
    const config = ConfigSchema.parse({})
    for (const path of [
      'internal/access/generated/models.go',
      'src/__generated__/schema.ts',
      'api/client.gen.ts',
      'proto/user.pb.go',
      'proto/user_pb2.py',
      'lib/model.g.dart',
    ])
      expect({ path, generated: isGeneratedPath(config, path) }).toEqual({
        path,
        generated: true,
      })
    expect(isGeneratedPath(config, 'src/generator.ts')).toBe(false)
  })

  test('symbol lookup prefers hand-written code; the generated symbol stays reachable by handle', async () => {
    const { tc } = await project()
    const read = await runTool(readTool, tc, { target: 'add' })
    expect(read.split('\n')[0]).toContain('src/lib/math.ts#add')
    expect(read).toContain('x.gen.ts#add')
    const byHandle = await runTool(readTool, tc, { target: 'x.gen.ts#add' })
    expect(byHandle.split('\n')[0]).toContain(
      'x.gen.ts#add (exported) (generated)',
    )
  })

  test('search fills its limit from hand-written files first and tags generated ones', async () => {
    const { tc } = await project()
    const limited = await runTool(searchTool, tc, {
      query: 'return a + b',
      mode: 'text',
      limit: 1,
    })
    expect(limited).toContain('src/lib/math.ts (1)')
    expect(limited).not.toContain('x.gen.ts')
    const all = await runTool(searchTool, tc, {
      query: 'return a + b',
      mode: 'text',
    })
    expect(all.indexOf('src/lib/math.ts')).toBeLessThan(
      all.indexOf('x.gen.ts (1) (generated)'),
    )
  })

  test('outline lists generated files last; references tag usages in generated code', async () => {
    const { tc } = await project()
    const outline = await runTool(outlineTool, tc, { target: '**/*.ts' })
    expect(outline.trimEnd().split('\n\n').at(-1)).toStartWith(
      'x.gen.ts (typescript, 5 lines, 2 declarations, generated)',
    )
    const refs = await runTool(referencesTool, tc, {
      target: 'src/app.ts#main',
    })
    expect(refs).toMatch(/x\.gen\.ts:5 {2}call \[fromGenerated\] \(generated\)/)
  })

  test('map ranks generated symbols after hand-written ones', async () => {
    const { tc } = await project()
    const out = await runTool(mapTool, tc, {})
    const top = out.slice(out.indexOf('Most referenced'))
    expect(top).toContain('x.gen.ts#add (generated)')
    expect(top.indexOf('src/lib/math.ts#add')).toBeLessThan(
      top.indexOf('x.gen.ts#add'),
    )
  })
})
