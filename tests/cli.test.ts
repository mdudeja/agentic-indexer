import { afterEach, describe, expect, test } from 'bun:test'
import { rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { version } from '../package.json'
import {
  createTempWorkspace,
  type TempWorkspace,
} from './helpers/tempWorkspace'

let ws: TempWorkspace | undefined
afterEach(async () => {
  await ws?.cleanup()
  ws = undefined
})

const ENTRY = join(import.meta.dir, '..', 'index.ts')

/** Runs the CLI and captures its output. */
async function cli(...args: (string | Record<string, string>)[]) {
  const env = args.find((arg) => typeof arg === 'object') ?? {}
  const argv = args.filter((arg) => typeof arg === 'string')
  const proc = Bun.spawn(['bun', ENTRY, ...argv], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, ...env },
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { stdout, stderr, exitCode }
}

describe('cli', () => {
  test('--version prints the package version', async () => {
    const { stdout, exitCode } = await cli('--version')
    expect(stdout.trim()).toBe(`agentic-indexer ${version}`)
    expect(exitCode).toBe(0)
  })

  test('no command prints usage and exits 2', async () => {
    const { stdout, exitCode } = await cli()
    expect(stdout).toContain('Usage: agentic-indexer')
    expect(exitCode).toBe(2)
  })

  test('unknown flags and bad values are user errors without a stack trace', async () => {
    const unknown = await cli('doctor', '--nope')
    expect(unknown.exitCode).toBe(1)
    expect(unknown.stderr).not.toContain('    at ')

    const bad = await cli('doctor', '--examples', 'x', '--v1-db', 'x.db')
    expect(bad.stderr.trim()).toBe('Expected a positive integer, got "x".')
  })

  test('index builds the v2 index and doctor passes on it', async () => {
    ws = await createTempWorkspace(
      { 'README.md': '# hi\n', 'logo.png': new Uint8Array([0, 1]) },
      { git: true },
    )
    const indexed = await cli('index', '--cwd', ws.root, '--json')
    expect(indexed.exitCode).toBe(0)
    expect(JSON.parse(indexed.stdout)).toMatchObject({
      indexed: 2,
      counts: { text_only: 1, skipped: 1 },
    })
    const doctor = await cli('doctor', '--cwd', ws.root)
    expect(doctor.stdout).toContain('RESULT: PASS')
    expect(doctor.exitCode).toBe(0)
  })

  test('IDXR_DATA_DIR keeps the index out of the workspace', async () => {
    ws = await createTempWorkspace({ 'a.md': 'a\n' })
    const dataDir = join(ws.root, '..', `${basename(ws.root)}-data`)
    try {
      const { exitCode } = await cli('index', '--cwd', ws.root, {
        IDXR_DATA_DIR: dataDir,
      })
      expect(exitCode).toBe(0)
      expect(await Bun.file(join(dataDir, 'index.db')).exists()).toBe(true)
      expect(await Bun.file(join(ws.root, '.agentic')).exists()).toBe(false)
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  test('concurrent index runs on one workspace never hit "database is locked"', async () => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 300; i++) files[`f${i}.md`] = `file ${i}\n`
    ws = await createTempWorkspace(files, { git: true })
    const runs = await Promise.all(
      [0, 1, 2].map(() => cli('index', '--cwd', ws!.root)),
    )
    for (const run of runs) {
      expect(run.stderr).toBe('')
      expect(run.exitCode).toBe(0)
    }
  })
})
