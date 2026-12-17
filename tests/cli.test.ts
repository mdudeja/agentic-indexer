import { afterEach, describe, expect, test } from 'bun:test'
import { rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { version } from '../package.json'
import {
  createTempWorkspace,
  type TempWorkspace,
} from './helpers/tempWorkspace'
import { SAMPLE_FILES } from './helpers/sampleProject'
import { INIT_TIP } from 'src/cli/initCommand'
import { SKILL_DIR } from 'src/cli/instructionsCommand'
import { openIndex } from 'src/core/context'
import { AGENT_INSTRUCTIONS } from 'src/server'
import { defaultRegistry } from 'src/languages'
import { createToolContext, runTool, TOOLS } from 'src/tools'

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

    const bad = await cli('doctor', '--examples', 'x')
    expect(bad.stderr.trim()).toBe('Expected a positive integer, got "x".')
  })

  test('instructions, skill and hint need no workspace or init', async () => {
    ws = await createTempWorkspace({ 'a.md': 'a\n' })
    const instructions = await cli('instructions', '--cwd', ws.root)
    expect(instructions.exitCode).toBe(0)
    expect(instructions.stdout).toBe(AGENT_INSTRUCTIONS)
    const skill = await cli('skill')
    expect(skill.stdout.trim()).toBe(SKILL_DIR)
    expect(await Bun.file(join(SKILL_DIR, 'SKILL.md')).exists()).toBe(true)
    const proc = Bun.spawn(['bun', ENTRY, 'hint'], {
      stdin: new TextEncoder().encode(
        '{"tool_name":"Grep","tool_input":{"pattern":"runTool"}}',
      ),
      stdout: 'pipe',
      cwd: ws.root,
    })
    const hint = await new Response(proc.stdout).text()
    expect(await proc.exited).toBe(0)
    expect(JSON.parse(hint).hookSpecificOutput.hookEventName).toBe('PreToolUse')
  })

  test('commands refuse to run before init; init writes the config and its schema', async () => {
    ws = await createTempWorkspace({ 'a.md': 'a\n' })
    for (const args of [['index'], ['serve'], ['search', 'x']]) {
      const refused = await cli(...args, '--cwd', ws.root)
      expect(refused.exitCode).toBe(1)
      expect(refused.stderr.trim()).toBe(
        `No config at ${ws.root}/.agentic/indexer/config.json. Run \`agentic-indexer init --cwd ${ws.root}\` first.`,
      )
    }
    expect((await cli('search', '--help')).exitCode).toBe(0)
    const init = await cli('init', '--cwd', ws.root)
    expect(init.stdout).toContain('Created')
    expect(init.stdout.trim().split('\n').at(-1)).toBe(INIT_TIP)
    const config = await Bun.file(
      join(ws.root, '.agentic/indexer/config.json'),
    ).json()
    expect(config.$schema).toBe('./config.schema.json')
    expect(config.addons.summaries.enabled).toBe(false)
    const schema = await Bun.file(
      join(ws.root, '.agentic/indexer/config.schema.json'),
    ).json()
    expect(schema.properties.max_file_bytes.description).toContain(
      'rebuilds the index',
    )
    expect((await cli('index', '--cwd', ws.root)).exitCode).toBe(0)
  })

  test('index builds the index and doctor passes on it', async () => {
    ws = await createTempWorkspace(
      { 'README.md': '# hi\n', 'logo.png': new Uint8Array([0, 1]) },
      { git: true, init: true },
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
      const env = { IDXR_DATA_DIR: dataDir }
      expect((await cli('init', '--cwd', ws.root, env)).exitCode).toBe(0)
      const { exitCode } = await cli('index', '--cwd', ws.root, env)
      expect(exitCode).toBe(0)
      expect(await Bun.file(join(dataDir, 'config.json')).exists()).toBe(true)
      expect(await Bun.file(join(dataDir, 'index.db')).exists()).toBe(true)
      expect(await Bun.file(join(ws.root, '.agentic')).exists()).toBe(false)
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  test('concurrent index runs on one workspace never hit "database is locked"', async () => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 300; i++) files[`f${i}.md`] = `file ${i}\n`
    ws = await createTempWorkspace(files, { git: true, init: true })
    const runs = await Promise.all(
      [0, 1, 2].map(() => cli('index', '--cwd', ws!.root)),
    )
    for (const run of runs) {
      expect(run.stderr).toBe('')
      expect(run.exitCode).toBe(0)
    }
  })

  test('every tool runs from the CLI with the same output as the shared implementation', async () => {
    ws = await createTempWorkspace(SAMPLE_FILES, { git: true, init: true })
    const cli1 = await cli(
      'search',
      'add',
      '--mode',
      'symbol',
      '--cwd',
      ws.root,
    )
    const refs = await cli(
      'references',
      'src/lib/math.ts#add',
      '--no-text-mentions',
      '--cwd',
      ws.root,
    )
    expect(cli1.exitCode).toBe(0)
    expect(refs.exitCode).toBe(0)
    const ctx = openIndex(ws, defaultRegistry())
    try {
      const tc = createToolContext(ctx)
      const search = TOOLS.find((t) => t.name === 'search')!
      const references = TOOLS.find((t) => t.name === 'references')!
      expect(cli1.stdout.trimEnd()).toBe(
        await runTool(search, tc, { query: 'add', mode: 'symbol' }),
      )
      expect(refs.stdout.trimEnd()).toBe(
        await runTool(references, tc, {
          target: 'src/lib/math.ts#add',
          text_mentions: false,
        }),
      )
      expect(refs.stdout).not.toContain('Text mentions')
    } finally {
      ctx.store.close()
    }
  })

  test('tool help lists flags; bad tool flags are user errors', async () => {
    const help = await cli('read', '--help')
    expect(help.stdout).toContain(
      'Usage: agentic-indexer read <target> [options]',
    )
    expect(help.stdout).toContain('--max-lines')
    const bad = await cli('search', 'x', '--nope')
    expect(bad.exitCode).toBe(1)
    expect(bad.stderr).not.toContain('    at ')
    const top = await cli('--help')
    for (const tool of TOOLS) expect(top.stdout).toContain(`  ${tool.name}`)
  })
})
