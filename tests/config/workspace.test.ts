import { afterEach, describe, expect, test } from 'bun:test'
import { DEFAULT_MAX_FILE_BYTES } from 'src/config/schema'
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
})
