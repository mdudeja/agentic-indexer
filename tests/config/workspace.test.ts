import { afterEach, describe, expect, test } from 'bun:test'
import { DEFAULT_LSP_SERVERS, DEFAULT_MAX_FILE_BYTES } from 'src/config/schema'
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
  test('defaults apply when no config file exists', async () => {
    ws = await createTempWorkspace({})
    const config = await loadConfig(ws.root)
    expect(config.max_file_bytes).toBe(DEFAULT_MAX_FILE_BYTES)
    expect(config.ignore_patterns).toContain('node_modules/')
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
