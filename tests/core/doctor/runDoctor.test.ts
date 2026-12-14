import { afterEach, describe, expect, test } from 'bun:test'
import { doctorPassed, formatDoctorReport, runDoctor } from 'src/core/doctor'
import type {
  IndexedFileInfo,
  IndexedSymbolInfo,
  IndexReader,
} from 'src/core/doctor/types'
import {
  createTempWorkspace,
  type TempWorkspace,
} from '../../helpers/tempWorkspace'

/** In-memory index used to drive doctor without a real store. */
class FakeReader implements IndexReader {
  readonly label = 'fake'
  constructor(
    private readonly files: IndexedFileInfo[],
    private readonly symbols: Record<string, IndexedSymbolInfo[]>,
    private readonly users: Record<string, string[]> = {},
    readonly reextractDiff?: (path: string) => Promise<number>,
  ) {}
  listFiles = () => this.files
  symbolsInFile = (path: string) => this.symbols[path] ?? []
  usageFiles = ({ name }: { name: string }) => new Set(this.users[name] ?? [])
  hashContent = (bytes: Uint8Array) => Bun.hash(bytes).toString(16)
  close() {}
}

const hashOf = (text: string) =>
  Bun.hash(new TextEncoder().encode(text)).toString(16)
const sym = (
  name: string,
  line: number,
  exported = true,
): IndexedSymbolInfo => ({
  name,
  line,
  exported,
})

const SOURCES = {
  'src/api.ts': 'export function load() {}\nexport const LIMIT = 5\n',
  'src/app.ts': "import { load, LIMIT } from './api'\nload(LIMIT)\n",
  'src/view.tsx': 'export function View() {}\n',
  'README.md': 'docs\n',
  'logo.png': new Uint8Array([0x89, 0x50, 0x00, 0x01]),
}

let ws: TempWorkspace | undefined
afterEach(async () => {
  await ws?.cleanup()
  ws = undefined
})

/** An index that matches SOURCES exactly. */
function healthyIndex(): FakeReader {
  return new FakeReader(
    [
      {
        path: 'src/api.ts',
        hash: hashOf(SOURCES['src/api.ts']),
        status: 'indexed',
      },
      {
        path: 'src/app.ts',
        hash: hashOf(SOURCES['src/app.ts']),
        status: 'indexed',
      },
      {
        path: 'src/view.tsx',
        hash: hashOf(SOURCES['src/view.tsx']),
        status: 'indexed',
      },
      {
        path: 'README.md',
        hash: hashOf(SOURCES['README.md']),
        status: 'text_only',
      },
      { path: 'logo.png', hash: '', status: 'skipped' },
    ],
    {
      'src/api.ts': [sym('load', 1), sym('LIMIT', 2)],
      'src/view.tsx': [sym('View', 1)],
    },
    { load: ['src/app.ts'], LIMIT: ['src/app.ts'] },
    async () => 0,
  )
}

const targetsById = (report: Awaited<ReturnType<typeof runDoctor>>) =>
  Object.fromEntries(report.targets.map((t) => [t.id, t]))

describe('runDoctor', () => {
  test('a faithful index passes every target', async () => {
    ws = await createTempWorkspace(SOURCES)
    const report = await runDoctor(ws, healthyIndex())
    expect(report.inventory).toEqual({
      files: 5,
      text: 4,
      binary: 1,
      tooLarge: 0,
      supported: 3,
    })
    expect(report.targets.filter((t) => !t.pass)).toEqual([])
    expect(doctorPassed(report)).toBe(true)
    expect(formatDoctorReport(report)).toContain('RESULT: PASS')
  })

  test('detects each class of index fault', async () => {
    ws = await createTempWorkspace(SOURCES)
    const reader = new FakeReader(
      [
        {
          path: 'src/api.ts',
          hash: hashOf(SOURCES['src/api.ts']),
          status: 'indexed',
        },
        { path: 'src/app.ts', hash: 'outdated', status: 'indexed' },
        {
          path: 'src/view.tsx',
          hash: hashOf(SOURCES['src/view.tsx']),
          status: 'indexed',
        },
        { path: 'logo.png', hash: '', status: 'indexed' },
        { path: 'src/deleted.ts', hash: 'x', status: 'indexed' },
      ],
      { 'src/api.ts': [sym('load', 2)] },
      {},
      async () => 3,
    )
    const report = await runDoctor(ws, reader)
    const t = targetsById(report)

    expect(t.ghost_files!.value).toBe('2')
    expect(report.examples.ghost_files).toEqual([
      { location: 'logo.png', detail: 'binary, not marked skipped' },
      { location: 'src/deleted.ts', detail: 'deleted' },
    ])
    expect(report.examples.unindexed_files).toEqual([
      { location: 'README.md', detail: 'text' },
    ])
    expect(report.examples.hash_mismatches).toEqual([
      { location: 'src/app.ts' },
    ])
    expect(report.examples.stale_symbols).toEqual([
      { location: 'src/api.ts:2', detail: 'load' },
    ])
    expect(t.reextract_diffs!.value).toBe('6')
    expect(report.examples.files_without_symbols).toEqual([
      { location: 'src/view.tsx', detail: '1 declarations' },
    ])
    expect(t.export_recall!.value).toBe('33.3% (1/3)')
    expect(t.usage_recall!.value).toBe('0.0% (0/2)')
    expect(doctorPassed(report)).toBe(false)
  })

  test('re-extract target is reported as unavailable when the index cannot re-extract', async () => {
    ws = await createTempWorkspace({ 'a.ts': 'export const a = 1\n' })
    const reader = new FakeReader(
      [
        {
          path: 'a.ts',
          hash: hashOf('export const a = 1\n'),
          status: 'indexed',
        },
      ],
      { 'a.ts': [sym('a', 1)] },
    )
    const t = targetsById(await runDoctor(ws, reader))
    expect(t.reextract_diffs!.unavailable).toBe('index cannot be re-extracted')
    expect(t.reextract_diffs!.pass).toBe(true)
  })

  test('usage recall counts a file only for the symbol whose module it imports, and never a file that declares the name itself', async () => {
    ws = await createTempWorkspace({
      'a.tsx': 'export type Props = {}\n',
      'b.tsx': 'export type Props = {}\nconst p: Props = {}\n',
      'c.tsx': "import type { Props } from './a'\n",
    })
    const files = ['a.tsx', 'b.tsx', 'c.tsx'].map((path) => ({
      path,
      hash: 'stale',
      status: 'indexed' as const,
    }))
    const reader = new FakeReader(
      files,
      { 'a.tsx': [sym('Props', 1)], 'b.tsx': [sym('Props', 1)] },
      { Props: ['c.tsx'] },
    )
    const t = targetsById(await runDoctor(ws, reader))
    // c.tsx imports from './a': it uses a.tsx#Props only. b.tsx declares its own Props.
    expect(t.usage_recall!.value).toBe('100.0% (1/1)')
  })
})
