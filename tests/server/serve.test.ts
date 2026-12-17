import { afterEach, describe, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { join } from 'node:path'
import { PROMPTS } from 'src/server/prompts'
import { TOOLS } from 'src/tools'
import { SAMPLE_FILES } from '../helpers/sampleProject'
import {
  createTempWorkspace,
  type TempWorkspace,
} from '../helpers/tempWorkspace'

const ENTRY = join(import.meta.dir, '..', '..', 'index.ts')

let ws: TempWorkspace | undefined
let client: Client | undefined
afterEach(async () => {
  await client?.close()
  await ws?.cleanup()
  client = undefined
  ws = undefined
})

const textOf = (result: Record<string, unknown>) =>
  (result.content as { type: string; text: string }[])[0]!.text

describe('serve over stdio', () => {
  test('answers tool calls, reflects edits, and exits when the client closes', async () => {
    ws = await createTempWorkspace(SAMPLE_FILES, { git: true, init: true })
    const transport = new StdioClientTransport({
      command: 'bun',
      args: [ENTRY, 'serve', '--cwd', ws.root],
      env: { ...process.env, IDXR_WATCHER_HEARTBEAT_MS: '100' } as Record<
        string,
        string
      >,
      stderr: 'pipe',
    })
    client = new Client({ name: 'test', version: '0' })
    await client.connect(transport)

    expect((await client.listTools()).tools).toHaveLength(TOOLS.length)
    expect((await client.listPrompts()).prompts).toHaveLength(PROMPTS.length)
    const first = await client.callTool({
      name: 'references',
      arguments: { target: 'src/lib/math.ts#add' },
    })
    expect(textOf(first)).toContain('src/app.ts:10')

    await ws.write(
      'src/late.ts',
      "import { add } from './lib/math'\nexport const late = add(5, 6)\n",
    )
    const second = await client.callTool({
      name: 'references',
      arguments: { target: 'src/lib/math.ts#add' },
    })
    expect(textOf(second)).toContain('src/late.ts:2')

    const pid = transport.pid
    await client.close()
    client = undefined
    expect(pid).toBeNumber()
    await waitForExit(pid!)
  }, 20_000)
})

/** Resolves once the process is gone (checked on each server-close event tick). */
async function waitForExit(pid: number): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      process.kill(pid, 0)
    } catch {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`serve (pid ${pid}) did not exit after the client closed`)
}
