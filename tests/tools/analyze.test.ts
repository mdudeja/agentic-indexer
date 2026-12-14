import { afterEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { runTool } from 'src/tools'
import { analyzeTool, gitChurn } from 'src/tools/analyze'
import {
  createSampleProject,
  SAMPLE_FILES,
  type SampleProject,
} from '../helpers/sampleProject'
import { createTempWorkspace, git } from '../helpers/tempWorkspace'

const FILES = {
  ...SAMPLE_FILES,
  'src/unused.ts': [
    'function lonely(): void {}',
    'export function orphan(): void {}',
    'export const _ignored = 1',
    'function mentioned(): void {}',
    'function recursive(n: number): number {',
    '  return n ? recursive(n - 1) : 0',
    '}',
    '',
  ].join('\n'),
  'docs/notes.md': 'The plugin loader calls mentioned by name.\n',
}

let p: SampleProject | undefined
afterEach(async () => {
  await p?.cleanup()
  p = undefined
})

/** Lines of the section whose title starts with `title`, without the title. */
function section(out: string, title: string): string[] {
  const block = out.split('\n\n').find((b) => b.startsWith(title))
  return block
    ? block
        .split('\n')
        .slice(1)
        .map((l) => l.trim())
    : []
}

describe('analyze', () => {
  test('dead code is split by confidence; underscores, entry points and self-recursion are handled', async () => {
    p = await createSampleProject(FILES)
    const out = await runTool(analyzeTool, p.tc, { mode: 'dead' })
    expect(section(out, 'Not exported and never used')).toEqual([
      'function src/unused.ts#lonely  src/unused.ts:1',
      'function src/unused.ts#recursive  src/unused.ts:5',
    ])
    expect(section(out, 'Exported, but nothing')).toEqual([
      'constant src/other.ts#value  src/other.ts:5',
      'function src/unused.ts#orphan  src/unused.ts:2',
    ])
    expect(
      section(out, 'No linked users, but the name appears elsewhere'),
    ).toEqual([
      'function src/unused.ts#mentioned  src/unused.ts:4  (1 mentions, first docs/notes.md:1)',
    ])
    expect(out).not.toContain('_ignored')
    expect(out).not.toContain('src/app.ts#main') // an entry point's export
    expect(out).not.toContain('src/lib/math.ts#')
  })

  test('coupling lists depended-on files and directory edges from resolved imports', async () => {
    p = await createSampleProject()
    const out = await runTool(analyzeTool, p.tc, { mode: 'coupling' })
    expect(section(out, 'Most depended on')[0]).toBe('2  src/lib/math.ts')
    expect(section(out, 'Directory dependencies')).toContain('2  src → src/lib')
    expect(out).toContain('Directory cycles (each imports the other): 0')
  })

  test('hotspots weigh commits by size; outside git there is no history', async () => {
    p = await createSampleProject()
    const commit = async (message: string) => {
      await git(p!.root, 'add', '-A')
      await git(
        p!.root,
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@t',
        'commit',
        '-qm',
        message,
      )
    }
    await commit('one')
    await p.write(
      'src/lib/math.ts',
      `${await Bun.file(join(p.root, 'src/lib/math.ts')).text()}// more\n`,
    )
    await commit('two')
    const out = await runTool(analyzeTool, p.tc, { mode: 'hotspots' })
    const rows = out.split('\n').filter((l) => /^\s+\d/.test(l))
    expect(rows[0]).toMatch(/^\s+2\s+22\s+2\s+src\/lib\/math\.ts$/)
    const plain = await createTempWorkspace({ 'a.ts': '' })
    try {
      expect(await gitChurn(plain.root, '1 year ago')).toBeNull()
    } finally {
      await plain.cleanup()
    }
  })
})
