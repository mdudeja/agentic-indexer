import { afterEach, describe, expect, test } from 'bun:test'
import { DEFAULT_LSP_SERVERS, DEFAULT_MAX_FILE_BYTES } from 'src/config/schema'
import { initWorkspace } from 'src/config/init'
import {
  ConfigError,
  configPathFor,
  loadConfig,
  openWorkspace,
  parseConfig,
} from 'src/config/workspace'
import {
  createTempWorkspace,
  type TempWorkspace,
} from '../helpers/tempWorkspace'

let ws: TempWorkspace | undefined
afterEach(async () => {
  await ws?.cleanup()
  ws = undefined
})

describe('config', () => {
  test('a workspace without a config asks for init; init writes every default', async () => {
    ws = await createTempWorkspace({})
    await expect(loadConfig(ws.root)).rejects.toThrow(
      /^No config at .*config\.json\. Run `agentic-indexer init --cwd .*` first\.$/,
    )
    const result = await initWorkspace(ws.root)
    expect(result).toMatchObject({ existed: false, added: [], removed: [] })
    const config = await loadConfig(ws.root)
    expect(config.max_file_bytes).toBe(DEFAULT_MAX_FILE_BYTES)
    expect(config.ignore_patterns).toContain('node_modules/')
    const written = await Bun.file(configPathFor(ws.root)).json()
    expect(Object.keys(written)[0]).toBe('$schema')
    expect(written.addons.lsp.servers).toEqual(DEFAULT_LSP_SERVERS)
  })

  test('init again keeps user values, adds new settings, drops unsupported ones', async () => {
    ws = await createTempWorkspace({})
    await Bun.write(
      configPathFor(ws.root),
      JSON.stringify({
        max_file_bytes: 10,
        old_setting: true,
        addons: {
          summaries: { enabled: true, model: 'my-model', retired: 1 },
          lsp: { servers: { go: { command: ['gopls', '-v'] } } },
        },
      }),
    )
    const result = await initWorkspace(ws.root)
    expect(result.existed).toBe(true)
    expect(result.removed).toEqual(['old_setting', 'addons.summaries.retired'])
    expect(result.added).toContain('ignore_patterns')
    expect(result.added).toContain('addons.summaries.provider')
    expect(result.added).toContain('addons.embeddings')
    expect(result.added).not.toContain('addons.lsp.servers.typescript')
    const config = await loadConfig(ws.root)
    expect(config.max_file_bytes).toBe(10)
    expect(config.addons.summaries).toMatchObject({
      enabled: true,
      model: 'my-model',
      min_lines: 5,
    })
    // A record such as `servers` is the user's whole value, not merged with the defaults.
    expect(config.addons.lsp.servers).toEqual({
      go: { command: ['gopls', '-v'] },
    })
    expect(await initWorkspace(ws.root)).toMatchObject({
      added: [],
      removed: [],
    })
  })

  test('init leaves an invalid config untouched', async () => {
    ws = await createTempWorkspace({})
    const broken = JSON.stringify({ max_file_bytes: 'big' })
    await Bun.write(configPathFor(ws.root), broken)
    await expect(initWorkspace(ws.root)).rejects.toThrow(/max_file_bytes/)
    expect(await Bun.file(configPathFor(ws.root)).text()).toBe(broken)
  })

  test('the config file overrides individual fields', async () => {
    ws = await createTempWorkspace({})
    await Bun.write(
      configPathFor(ws.root),
      JSON.stringify({ max_file_bytes: 10 }),
    )
    const opened = await openWorkspace(ws.root)
    expect(opened.config.max_file_bytes).toBe(10)
    expect(opened.config.ignore_patterns).toContain('.git/')
    expect(opened.dataDir).toBe(`${ws.root}/.agentic/indexer`)
  })

  test('unknown keys and wrong types fail loudly', () => {
    expect(() => parseConfig('{"max_files": 1}', 'c.json')).toThrow(ConfigError)
    expect(() => parseConfig('{"max_file_bytes": "big"}', 'c.json')).toThrow(
      /max_file_bytes/,
    )
    expect(() => parseConfig('{', 'c.json')).toThrow(/not valid JSON/)
  })

  test('add-ons are off by default; a partial addons block keeps the other defaults', () => {
    const defaults = parseConfig('{}', 'c.json').addons
    expect(defaults.lsp.enabled).toBe(false)
    expect(defaults.summaries.enabled).toBe(false)
    expect(defaults.embeddings.enabled).toBe(false)
    expect(defaults.lsp.servers).toEqual(DEFAULT_LSP_SERVERS)
    const partial = parseConfig(
      '{"addons": {"summaries": {"enabled": true}}}',
      'c.json',
    ).addons
    expect(partial.summaries).toMatchObject({
      enabled: true,
      provider: 'anthropic',
      write_to_source: false,
    })
    expect(partial.embeddings.enabled).toBe(false)
    // The default servers build and download nothing.
    expect(DEFAULT_LSP_SERVERS.rust!.initialization_options).toMatchObject({
      cargo: { buildScripts: { enable: false } },
      procMacro: { enable: false },
    })
    // Keys never come from the config file.
    expect(() =>
      parseConfig('{"addons": {"summaries": {"api_key": "x"}}}', 'c.json'),
    ).toThrow(/api_key/)
  })
})
