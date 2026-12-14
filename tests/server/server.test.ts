import { afterEach, describe, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createMcpServer, SERVER_INSTRUCTIONS } from 'src/server'
import { TOOLS } from 'src/tools'
import {
  createSampleProject,
  type SampleProject,
} from '../helpers/sampleProject'

let p: SampleProject | undefined
let client: Client | undefined
afterEach(async () => {
  await client?.close()
  await p?.cleanup()
  client = undefined
  p = undefined
})

async function connect(): Promise<Client> {
  p = await createSampleProject()
  const server = createMcpServer(p.tc)
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  client = new Client({ name: 'test', version: '0' })
  await Promise.all([server.connect(serverSide), client.connect(clientSide)])
  return client
}

const textOf = (result: Record<string, unknown>) =>
  (result.content as { type: string; text: string }[])[0]!.text

describe('MCP server', () => {
  test('advertises every tool and the usage instructions', async () => {
    const c = await connect()
    const { tools } = await c.listTools()
    expect(tools.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name))
    for (const name of [
      'map',
      'outline',
      'search',
      'read',
      'references',
      'graph',
      'analyze',
      'status',
    ])
      expect(SERVER_INSTRUCTIONS).toContain(`- ${name}:`)
    expect(c.getInstructions()).toBe(SERVER_INSTRUCTIONS)
    const search = tools.find((t) => t.name === 'search')!
    expect(Object.keys(search.inputSchema.properties ?? {})).toEqual([
      'query',
      'mode',
      'path',
      'limit',
      'case_sensitive',
    ])
  })

  test('tool calls return the same text as the shared implementation', async () => {
    const c = await connect()
    const result = await c.callTool({
      name: 'references',
      arguments: { target: 'src/lib/math.ts#add' },
    })
    expect(result.isError).toBeFalsy()
    expect(textOf(result)).toContain(
      'Imported (linked through an import that resolves to the definition): 1',
    )
  })

  test('invalid arguments come back as a tool error, not a crash', async () => {
    const c = await connect()
    const result = await c.callTool({
      name: 'search',
      arguments: { query: '' },
    })
    expect(result.isError).toBe(true)
  })
})
