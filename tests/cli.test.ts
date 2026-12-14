import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { version } from '../package.json'

const ENTRY = join(import.meta.dir, '..', 'index.ts')

/** Runs the CLI and captures its output. */
async function cli(...args: string[]) {
  const proc = Bun.spawn(['bun', ENTRY, ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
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

  test('doctor without --v1-db explains that no v2 index exists yet', async () => {
    const { stderr, exitCode } = await cli('doctor', '--cwd', import.meta.dir)
    expect(stderr).toContain('No v2 index exists yet')
    expect(exitCode).toBe(1)
  })
})
