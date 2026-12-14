import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { BackgroundEnricher, type EnrichReport } from 'src/addons/enrich'
import { startSession } from 'src/cli/session'
import { ConfigSchema } from 'src/config/schema'
import { runTool } from 'src/tools'
import { statusTool } from 'src/tools/status'
import {
  createSampleProject,
  SAMPLE_FILES,
  type SampleProject,
} from '../helpers/sampleProject'
import {
  createTempWorkspace,
  type TempWorkspace,
} from '../helpers/tempWorkspace'
import { EventLog } from '../helpers/waiting'

const ENTRY = join(import.meta.dir, '..', '..', 'index.ts')

/** A local OpenAI-compatible server (like Ollama's `/v1`): chat completions and embeddings. */
let ollama: ReturnType<typeof Bun.serve>
let calls: string[]
beforeEach(() => {
  calls = []
  ollama = Bun.serve({
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname
      const body = (await request.json()) as {
        messages?: { content: string }[]
        input?: string[]
      }
      calls.push(path)
      if (path === '/v1/chat/completions') {
        const prompt = body.messages!.at(-1)!.content
        const name = /Declaration: \w+ ([\w.]+)/.exec(prompt)![1]
        return Response.json({
          choices: [{ message: { content: `Handles ${name}.` } }],
        })
      }
      return Response.json({
        data: body.input!.map((_, index) => ({ index, embedding: [1, 0, 0] })),
      })
    },
  })
})

let p: SampleProject | undefined
let ws: TempWorkspace | undefined
afterEach(async () => {
  ollama.stop(true)
  await p?.cleanup()
  await ws?.cleanup()
  p = undefined
  ws = undefined
})

function addons(enabled = true) {
  const common = { enabled, model: 'm', base_url: `${ollama.url.href}v1` }
  return ConfigSchema.parse({
    addons: {
      summaries: { ...common, provider: 'openai' },
      embeddings: common,
    },
  }).addons
}

describe('enrichment', () => {
  test('the watcher leader enriches in the background after its first reconcile', async () => {
    p = await createSampleProject(undefined, { config: { addons: addons() } })
    const enriched = new EventLog<EnrichReport>()
    const session = startSession(p.tc, { onEnriched: enriched.push })
    try {
      const report = await enriched.waitFor(() => true)
      expect(report.summaries?.ok).toBeGreaterThan(0)
      expect(report.embeddings?.embedded).toBeGreaterThan(0)
      // Summaries run first so the embedded texts include them.
      expect(calls.indexOf('/v1/embeddings')).toBeGreaterThan(
        calls.lastIndexOf('/v1/chat/completions'),
      )
      const status = await runTool(statusTool, p.tc, {})
      expect(status).toMatch(
        /Summaries: on \(openai m\): \d+ summarised, 0 skipped as trivial, 0 rejected, 0 waiting/,
      )
      expect(status).toMatch(
        /Embeddings: on \(m@[\w.:]+\): (\d+) of \1 declarations embedded/,
      )
    } finally {
      await session.stop()
    }
  })

  test('requests during a run coalesce into one more run; nothing runs when disabled', async () => {
    p = await createSampleProject(undefined, { config: { addons: addons() } })
    const runs = new EventLog<EnrichReport>()
    const enricher = new BackgroundEnricher(p.ctx, p.tc.resolver, runs.push)
    enricher.schedule()
    enricher.schedule()
    enricher.schedule()
    await runs.waitFor(() => runs.all.length === 2)
    await enricher.stop()
    expect(runs.all).toHaveLength(2)
    expect(runs.all[1]!.summaries?.candidates).toBe(0)

    p.ctx.ws.config = { ...p.ctx.ws.config, addons: addons(false) }
    const idle = new BackgroundEnricher(p.ctx, p.tc.resolver, runs.push)
    idle.schedule()
    await idle.stop()
    expect(runs.all).toHaveLength(2)
  })

  test('the enrich command counts, then runs, the jobs', async () => {
    ws = await createTempWorkspace(SAMPLE_FILES)
    await ws.write(
      '.agentic/indexer/config.json',
      JSON.stringify({ addons: addons() }),
    )
    const run = async (...args: string[]) => {
      const proc = Bun.spawn(
        ['bun', ENTRY, 'enrich', '--cwd', ws!.root, ...args],
        { stdout: 'pipe', stderr: 'pipe' },
      )
      const [out, err, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ])
      return { out, err, code }
    }
    const dry = await run('--dry-run', '--summaries')
    expect(dry.out).toMatch(
      /^Summaries: \d+ declarations would be sent to the model\.\n$/,
    )
    expect(calls).toEqual([])
    const real = await run()
    expect(real.code).toBe(0)
    expect(real.out).toMatch(
      /Summaries: \d+ written, 0 skipped by the model, 0 rejected, 0 failed/,
    )
    expect(real.out).toMatch(/Embeddings: (\d+) of \1 missing texts embedded\./)
    // Progress goes to stderr: piped, so a start line and a line per 10% up to 100%.
    expect(real.err).toMatch(/^Summaries: (\d+) to send to m\n/)
    expect(real.err).toMatch(/Summaries: (\d+)\/\1 \(100%\)/)
    expect(real.err).toMatch(/Embeddings: (\d+)\/\1 \(100%\)/)
    expect(dry.err).toBe('')
  })
})
