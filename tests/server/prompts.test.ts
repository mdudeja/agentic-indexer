import { afterEach, describe, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { join } from 'node:path'
import { createMcpServer } from 'src/server'
import { PROMPTS } from 'src/server/prompts'
import {
  createSampleProject,
  type SampleProject,
} from '../helpers/sampleProject'
import { commitAll } from '../helpers/tempWorkspace'

let p: SampleProject | undefined
let client: Client | undefined
afterEach(async () => {
  await client?.close()
  await p?.cleanup()
  client = undefined
  p = undefined
})

/** Connects a client to a server over the sample project, optionally committed and then edited. */
async function connect(options: { edited?: boolean } = {}): Promise<Client> {
  p = await createSampleProject()
  if (options.edited) {
    await commitAll(p.root, 'base')
    const path = 'src/lib/math.ts'
    const text = await Bun.file(join(p.root, path)).text()
    await p.write(
      path,
      text.replace('add(a: number, b: number)', 'add(a: number, b = 1)'),
    )
  }
  const server = createMcpServer(p.tc)
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  client = new Client({ name: 'test', version: '0' })
  await Promise.all([server.connect(serverSide), client.connect(clientSide)])
  return client
}

async function promptText(
  c: Client,
  name: string,
  args: Record<string, string> = {},
): Promise<string> {
  const result = await c.getPrompt({ name, arguments: args })
  expect(result.messages).toHaveLength(1)
  expect(result.messages[0]!.role).toBe('user')
  return (result.messages[0]!.content as { text: string }).text
}

describe('MCP prompts', () => {
  test('every prompt is listed with its arguments', async () => {
    const c = await connect()
    const { prompts } = await c.listPrompts()
    expect(prompts.map((pr) => pr.name)).toEqual(PROMPTS.map((pr) => pr.name))
    const beforeChange = prompts.find((pr) => pr.name === 'before-change')!
    expect(beforeChange.arguments).toEqual([
      expect.objectContaining({ name: 'symbol', required: true }),
    ])
    const review = prompts.find((pr) => pr.name === 'review-changes')!
    expect(review.arguments?.map((a) => [a.name, a.required])).toEqual([
      ['since', false],
      ['format', false],
    ])
  })

  test('review-changes embeds the reading order, then asks for a walk-through', async () => {
    const c = await connect({ edited: true })
    const text = await promptText(c, 'review-changes')
    const lines = text.split('\n')
    expect(lines[0]).toBe('agentic-indexer `changes` since HEAD:')
    expect(lines[2]).toBe('```text')
    expect(text).toContain('src/lib/math.ts  M  ~add (signature)')
    expect(text).toEndWith(
      '```\n\nWalk me through these changes in this order, and point out anything that looks risky or unfinished.',
    )
  })

  test('outside a usable revision, the plain answer is passed through', async () => {
    const c = await connect()
    expect(await promptText(c, 'review-changes')).toContain(
      'No changes to show: "HEAD" is not a commit in this repository (no commits yet?).',
    )
  })

  test('map-diagram keeps the Mermaid block as is; dot gets a dot fence', async () => {
    const c = await connect()
    const mermaid = await promptText(c, 'map-diagram', {
      path: 'src/lib, src',
      depth: '1',
    })
    expect(mermaid).toStartWith(
      'agentic-indexer `map` diagram of src/lib, src:\n\n```mermaid\nflowchart LR',
    )
    expect(mermaid).toContain(
      'Show the diagram above as it is, then describe the main parts',
    )
    const dot = await promptText(c, 'map-diagram', { format: 'dot' })
    expect(dot).toContain('```dot\ndigraph "map" {')
  })

  test('explore embeds the overview for several paths', async () => {
    const c = await connect()
    const text = await promptText(c, 'explore', { path: 'src/lib,src' })
    expect(text).toContain('5 files under src/lib, src')
    expect(text).toContain(
      'Directories:\n  src/lib:\n    (all files are at the top level)\n  src:\n    src/lib/',
    )
    expect(text).toContain('where I should start reading')
  })

  test('before-change embeds usages and impact; the symbol is required', async () => {
    const c = await connect()
    const text = await promptText(c, 'before-change', {
      symbol: 'src/lib/math.ts#add',
    })
    expect(text).toContain('function src/lib/math.ts#add (exported)')
    expect(text).toContain('Tests to run: src/app.test.ts')
    expect(
      c.getPrompt({ name: 'before-change', arguments: {} }),
    ).rejects.toThrow()
  })

  test('a bad argument is an MCP error, not an empty answer', async () => {
    const c = await connect()
    expect(
      c.getPrompt({ name: 'map-diagram', arguments: { depth: 'deep' } }),
    ).rejects.toThrow()
  })
})
