import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { runEmbeddingJob } from 'src/addons/embeddings/job'
import { createEmbeddingProvider } from 'src/addons/embeddings/providers'
import { ConfigSchema } from 'src/config/schema'
import { runTool } from 'src/tools'
import { searchTool } from 'src/tools/search'
import {
  createSampleProject,
  type SampleProject,
} from '../helpers/sampleProject'

const DIMENSIONS = 64

/** Bag-of-words vector: each lower-cased word adds 1 to a hashed dimension. */
function bagOfWords(text: string): number[] {
  const vector = new Array<number>(DIMENSIONS).fill(0)
  for (const word of text.toLowerCase().match(/[a-z]+/g) ?? [])
    vector[Number(Bun.hash(word) % BigInt(DIMENSIONS))]! += 1
  return vector
}

/** A local stand-in for an OpenAI-compatible `/embeddings` endpoint, counting the texts it embedded. */
let server: ReturnType<typeof Bun.serve>
let embedded: string[]
beforeEach(() => {
  embedded = []
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { model: string; input: string[] }
      embedded.push(...body.input)
      // Out of order on purpose: clients must sort by index.
      return Response.json({
        data: body.input
          .map((text, index) => ({ index, embedding: bagOfWords(text) }))
          .reverse(),
      })
    },
  })
})

let p: SampleProject | undefined
afterEach(async () => {
  server.stop(true)
  await p?.cleanup()
  p = undefined
})

function embeddingsConfig(enabled = true) {
  return {
    addons: ConfigSchema.parse({
      addons: {
        embeddings: {
          enabled,
          model: 'bag',
          base_url: server.url.href,
          batch_size: 2,
        },
      },
    }).addons,
  }
}

describe('embeddings', () => {
  test('the job embeds each distinct text once; a new summary re-embeds only its symbol', async () => {
    p = await createSampleProject(undefined, { config: embeddingsConfig() })
    const first = await runEmbeddingJob(p.ctx)
    expect(first).toMatchObject({ failed: 0, error: null })
    expect(first.embedded).toBe(first.missing)
    expect(embedded.some((t) => t.startsWith('method Calc.plus'))).toBe(true)
    expect(embedded.some((t) => t.includes('app.test.ts'))).toBe(false)

    expect((await runEmbeddingJob(p.ctx)).missing).toBe(0)
    const mul = p.ctx.store.symbolsByName('mul')[0]!
    p.ctx.store.saveSummary({
      contentHash: mul.contentHash,
      summary: 'Multiplies numbers.',
      outcome: 'ok',
      model: 'm',
      createdAt: Date.now(),
    })
    embedded = []
    expect((await runEmbeddingJob(p.ctx)).embedded).toBe(1)
    expect(embedded[0]).toContain('Multiplies numbers.')
  })

  test('semantic search ranks declarations by similarity and says when coverage is partial', async () => {
    p = await createSampleProject(undefined, { config: embeddingsConfig() })
    await runEmbeddingJob(p.ctx)
    const out = await runTool(searchTool, p.tc, {
      query: 'calc plus reset',
      mode: 'semantic',
      limit: 3,
    })
    expect(out.split('\n')[0]).toMatch(
      /^\d\.\d\d {2}method src\/lib\/math\.ts#Calc\.(plus|reset)/,
    )
    expect(out).not.toContain('Embeddings cover')

    p.ctx.store.db.run(
      'DELETE FROM embeddings WHERE rowid IN (SELECT rowid FROM embeddings LIMIT 2)',
    )
    const partial = await runTool(searchTool, p.tc, {
      query: 'calc',
      mode: 'semantic',
    })
    expect(partial).toMatch(/Embeddings cover \d+ of \d+ declarations/)
  })

  test('semantic search explains when it cannot run', async () => {
    p = await createSampleProject(undefined, {
      config: embeddingsConfig(false),
    })
    expect(
      await runTool(searchTool, p.tc, { query: 'x', mode: 'semantic' }),
    ).toContain('Semantic search unavailable: semantic search needs embeddings')
    p.ctx.ws.config = { ...p.ctx.ws.config, ...embeddingsConfig(true) }
    expect(
      await runTool(searchTool, p.tc, { query: 'x', mode: 'semantic' }),
    ).toContain(`no embeddings stored yet for bag@${server.url.host}`)
  })

  test('the provider normalises vectors, rejects mismatched answers, and needs a key only for OpenAI itself', async () => {
    const config = embeddingsConfig().addons.embeddings
    const provider = createEmbeddingProvider(config)
    expect(provider.model).toBe(`bag@${server.url.host}`)
    const [vector] = await provider.embed(['alpha beta beta'])
    expect(Math.hypot(...vector!)).toBeCloseTo(1, 5)
    server.stop(true)
    server = Bun.serve({ port: 0, fetch: () => Response.json({ data: [] }) })
    await expect(
      createEmbeddingProvider({ ...config, base_url: server.url.href }).embed([
        'a',
      ]),
    ).rejects.toThrow(`${server.url.host} returned 0 vectors for 1 texts`)
    expect(() =>
      createEmbeddingProvider(
        { ...config, provider: 'openai', base_url: undefined },
        {},
      ),
    ).toThrow('IDXR_OPENAI_API_KEY is not set')
  })

  test('presets name the cheapest model of each vendor, its endpoint and key variable', async () => {
    const preset = (provider: string, env: Record<string, string> = {}) =>
      createEmbeddingProvider(
        ConfigSchema.parse({ addons: { embeddings: { provider } } }).addons
          .embeddings,
        env,
      )
    expect(preset('ollama').model).toBe('nomic-embed-text@localhost:11434')
    expect(preset('openai', { IDXR_OPENAI_API_KEY: 'k' }).model).toBe(
      'text-embedding-3-small@api.openai.com',
    )
    expect(preset('gemini', { IDXR_GEMINI_API_KEY: 'k' }).model).toBe(
      'gemini-embedding-001@generativelanguage.googleapis.com',
    )
    expect(preset('voyage', { IDXR_VOYAGE_API_KEY: 'k' }).model).toBe(
      'voyage-3.5-lite@api.voyageai.com',
    )
    expect(() => preset('voyage')).toThrow('IDXR_VOYAGE_API_KEY is not set')
  })
})
