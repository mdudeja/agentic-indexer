import { afterEach, describe, expect, test } from 'bun:test'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { loadUserEnv, parseEnv, userEnvPath } from 'src/config/userEnv'
import {
  createTempWorkspace,
  type TempWorkspace,
} from '../helpers/tempWorkspace'

const ENTRY = join(import.meta.dir, '..', '..', 'index.ts')

let ws: TempWorkspace | undefined
afterEach(async () => {
  await ws?.cleanup()
  ws = undefined
})

describe('per-user env file', () => {
  test('parses dotenv syntax', () => {
    const text = [
      '# comment',
      'PLAIN=value # trailing comment',
      'export EXPORTED=yes',
      "SINGLE='a # b \\n'",
      'DOUBLE="line\\nnext \\"quoted\\""',
      'EMPTY=',
      'not a line',
      '  SPACED = spaced  ',
    ].join('\n')
    expect(parseEnv(text)).toEqual([
      ['PLAIN', 'value'],
      ['EXPORTED', 'yes'],
      ['SINGLE', 'a # b \\n'],
      ['DOUBLE', 'line\nnext "quoted"'],
      ['EMPTY', ''],
      ['SPACED', 'spaced'],
    ])
  })

  test('lives under XDG_CONFIG_HOME unless IDXR_ENV_FILE names another file', () => {
    expect(userEnvPath({ XDG_CONFIG_HOME: '/c' })).toBe(
      '/c/agentic-indexer/.env',
    )
    expect(
      userEnvPath({ XDG_CONFIG_HOME: '/c', IDXR_ENV_FILE: '/x/.env' }),
    ).toBe('/x/.env')
    expect(userEnvPath({})).toEndWith('/.config/agentic-indexer/.env')
  })

  test('variables already set win; a missing file sets nothing', async () => {
    ws = await createTempWorkspace({ 'user.env': 'A=from-file\nB=from-file\n' })
    const env: Record<string, string | undefined> = { A: 'from-shell' }
    expect(await loadUserEnv(join(ws.root, 'user.env'), env)).toEqual(['B'])
    expect(env).toEqual({ A: 'from-shell', B: 'from-file' })
    expect(await loadUserEnv(join(ws.root, 'missing.env'), env)).toEqual([])
  })

  test("the linked command reads the user file, never the workspace's .env", async () => {
    ws = await createTempWorkspace({ 'a.md': 'a\n' })
    const userData = `${ws.root}-user-data`
    const projectData = `${ws.root}-project-data`
    await ws.write('.env', `IDXR_DATA_DIR=${projectData}\n`)
    await ws.write(
      'config-home/agentic-indexer/.env',
      `IDXR_DATA_DIR=${userData}\n`,
    )
    const { IDXR_DATA_DIR: _unset, IDXR_ENV_FILE: _none, ...env } = process.env
    // Run through the shebang, from inside the workspace, as `bun link` would.
    const run = (extra: Record<string, string> = {}) =>
      Bun.spawn([ENTRY, 'init', '--cwd', ws!.root], {
        cwd: ws!.root,
        env: {
          ...env,
          XDG_CONFIG_HOME: join(ws!.root, 'config-home'),
          ...extra,
        },
        stdout: 'pipe',
        stderr: 'pipe',
      }).exited
    try {
      expect(await run()).toBe(0)
      expect(await Bun.file(join(userData, 'config.json')).exists()).toBe(true)
      expect(await Bun.file(join(projectData, 'config.json')).exists()).toBe(
        false,
      )
      const shellData = `${ws.root}-shell-data`
      expect(await run({ IDXR_DATA_DIR: shellData })).toBe(0)
      expect(await Bun.file(join(shellData, 'config.json')).exists()).toBe(true)
      await rm(shellData, { recursive: true, force: true })
    } finally {
      await rm(userData, { recursive: true, force: true })
      await rm(projectData, { recursive: true, force: true })
    }
  })
})
