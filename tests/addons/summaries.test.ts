import { afterEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { isEligible, summaryCandidates } from 'src/addons/summaries/eligibility'
import { runSummaryJob } from 'src/addons/summaries/job'
import {
  buildSummaryPrompt,
  MAX_SUMMARY_CHARS,
  sanitizeSummary,
} from 'src/addons/summaries/prompt'
import {
  createSummaryProvider,
  type SummaryPrompt,
  type SummaryProvider,
} from 'src/addons/summaries/providers'
import { insertDocComments } from 'src/addons/summaries/writeBack'
import type { ProgressEvent } from 'src/addons/progress'
import { ConfigSchema } from 'src/config/schema'
import { openIndex } from 'src/core/context'
import type { Extractor } from 'src/core/extractor'
import { ensureFresh } from 'src/core/freshness'
import { runTool } from 'src/tools'
import { outlineTool } from 'src/tools/outline'
import { searchTool } from 'src/tools/search'
import { defaultRegistry } from 'src/languages'
import {
  createSampleProject,
  type SampleProject,
} from '../helpers/sampleProject'

/** Answers from a script keyed by declaration name, recording every prompt. */
function fakeProvider(
  answers: Record<string, string | null | Error> = {},
): SummaryProvider & { prompts: SummaryPrompt[] } {
  const prompts: SummaryPrompt[] = []
  return {
    model: 'fake-model',
    prompts,
    async generate(prompt) {
      prompts.push(prompt)
      const name = /Declaration: \w+ ([\w.]+)/.exec(prompt.user)![1]!
      const answer = answers[name] ?? `Does the ${name.toLowerCase()} work.`
      if (answer instanceof Error) throw answer
      return answer
    },
  }
}

function summariesConfig(options: Record<string, unknown> = {}) {
  return {
    addons: ConfigSchema.parse({
      addons: { summaries: { enabled: true, min_lines: 3, ...options } },
    }).addons,
  }
}

/** The same extractor under another version, which forces an index rebuild. */
function withVersion(extractor: Extractor, version: string): Extractor {
  return new Proxy(extractor, {
    get: (target, key) => {
      if (key === 'version') return version
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

let p: SampleProject | undefined
afterEach(async () => {
  await p?.cleanup()
  p = undefined
})

describe('summary prompt and sanitizer', () => {
  test('the prompt splits fixed rules from the declaration, with callers and a truncated body', () => {
    const body = Array.from({ length: 200 }, (_, i) => `  line${i}`).join('\n')
    const prompt = buildSummaryPrompt({
      symbol: {
        filePath: 'src/a.ts',
        name: 'load',
        qualifiedName: 'Repo.load',
        kind: 'method',
        parent: 'Repo',
        signature: 'load(id: string): Item',
      },
      language: 'typescript',
      source: body,
      callers: ['src/b.ts#main'],
    })
    expect(prompt.system).toContain('one sentence of about 25 words')
    expect(prompt.system).toContain('answer exactly SKIP')
    expect(prompt.user).toContain(
      'Declaration: method Repo.load (member of Repo)',
    )
    expect(prompt.user).toContain('Signature: load(id: string): Item')
    expect(prompt.user).toContain('Called from: src/b.ts#main')
    expect(prompt.user).toContain('… (80 more lines)')
  })

  test('cleans fences, markers, quotes, reasoning and a restated name', () => {
    const cases: [string, string][] = [
      ['Loads the user.', 'Loads the user.'],
      ['<think>hmm</think>\n"Loads the user"', 'Loads the user.'],
      ['```\n/** Loads the user. */\n```', 'Loads the user.'],
      ['// Loads the\n// user record', 'Loads the user record.'],
      ['load: loads the user.', 'Loads the user.'],
      ['`load()` returns the cached user', 'Returns the cached user.'],
    ]
    for (const [raw, expected] of cases)
      expect({ raw, clean: sanitizeSummary(raw, 'load') }).toEqual({
        raw,
        clean: { outcome: 'ok', text: expected },
      })
  })

  test('SKIP is kept as a decision; several paragraphs, empty or long output is rejected', () => {
    expect(sanitizeSummary('SKIP', 'x')).toEqual({ outcome: 'skip' })
    expect(sanitizeSummary(' skip. ', 'x')).toEqual({ outcome: 'skip' })
    expect(sanitizeSummary('One.\n\nTwo.', 'x').outcome).toBe('rejected')
    expect(sanitizeSummary('```\n```', 'x').outcome).toBe('rejected')
    expect(
      sanitizeSummary('word '.repeat(MAX_SUMMARY_CHARS), 'x').outcome,
    ).toBe('rejected')
  })
})

describe('eligibility', () => {
  test('only undocumented callables and types outside tests and generated code, exported or long enough', async () => {
    p = await createSampleProject(undefined, {
      config: summariesConfig({ min_lines: 4 }),
    })
    const names = summaryCandidates(p.ctx).map(
      (s) => `${s.filePath}#${s.qualifiedName}`,
    )
    expect(names).toContain('src/lib/math.ts#mul')
    expect(names).toContain('src/lib/math.ts#Calc')
    expect(names).not.toContain('src/lib/math.ts#add') // has a doc comment
    expect(names).not.toContain('src/lib/math.ts#PI') // a constant
    expect(names).not.toContain('src/lib/math.ts#Calc.reset') // 3 lines (min_lines 4), not exported
    expect(names.some((n) => n.startsWith('src/app.test.ts'))).toBe(false)
    const config = ConfigSchema.parse({ generated_patterns: ['src/lib/**'] })
    const mul = p.ctx.store.symbolsByName('mul')[0]!
    expect(isEligible(config, mul)).toBe(false)
  })
})

describe('summary job', () => {
  test('stores summaries by content, shows and searches them, and never asks twice', async () => {
    p = await createSampleProject(undefined, { config: summariesConfig() })
    const provider = fakeProvider({
      mul: 'Multiplies two numbers, ignoring overflow.',
      Calc: 'SKIP',
    })
    const first = await runSummaryJob(p.ctx, p.tc.resolver, { provider })
    expect(first.error).toBeNull()
    expect(first.ok + first.skip).toBe(first.candidates)
    expect(first.skip).toBe(1)
    expect(
      provider.prompts.find((pr) =>
        pr.user.includes('Declaration: function mul'),
      )?.user,
    ).toContain('Called from: src/app.ts#main')

    const outline = await runTool(outlineTool, p.tc, {
      target: 'src/lib/math.ts',
    })
    expect(outline).toContain(
      'function mul  function mul(a: number, b: number): number  — Multiplies two numbers, ignoring overflow. (summary)',
    )
    expect(outline).toContain(
      'function add  function add(a: number, b: number): number  — Adds two numbers.',
    )
    const search = await runTool(searchTool, p.tc, {
      query: 'overflow',
      mode: 'symbol',
    })
    expect(search).toContain('src/lib/math.ts#mul')

    const again = await runSummaryJob(p.ctx, p.tc.resolver, { provider })
    expect(again.candidates).toBe(0)
    expect(provider.prompts).toHaveLength(first.attempted)
  })

  test('reports its size and each finished call', async () => {
    p = await createSampleProject(undefined, { config: summariesConfig() })
    const events: ProgressEvent[] = []
    const report = await runSummaryJob(p.ctx, p.tc.resolver, {
      provider: fakeProvider(),
      onProgress: (event) => events.push(event),
    })
    expect(events[0]).toEqual({
      job: 'summaries',
      kind: 'start',
      total: report.candidates,
      model: 'fake-model',
    })
    const steps = events.filter((e) => e.kind === 'step')
    expect(steps).toHaveLength(report.candidates)
    expect(steps.at(-1)).toMatchObject({
      done: report.candidates,
      total: report.candidates,
    })
  })

  test('summaries survive an index rebuild: unchanged declarations are not summarised again', async () => {
    p = await createSampleProject(undefined, { config: summariesConfig() })
    await runSummaryJob(p.ctx, p.tc.resolver, { provider: fakeProvider() })
    p.ctx.store.close()
    const rebuilt = openIndex(
      p.ctx.ws,
      withVersion(defaultRegistry(), 'changed'),
    )
    p.ctx.store = rebuilt.store
    expect(rebuilt.store.rebuilt).toBe(true)
    await ensureFresh(p.ctx, 'repo')
    expect(summaryCandidates(p.ctx)).toEqual([])
    expect(
      p.ctx.store.summaryOf(p.ctx.store.symbolsByName('mul')[0]!.contentHash),
    ).toBe('Does the mul work.')
  })

  test('stops after repeated API failures and reports why; failed symbols stay candidates', async () => {
    p = await createSampleProject(undefined, {
      config: summariesConfig({ concurrency: 1 }),
    })
    const provider = fakeProvider()
    provider.generate = async () => {
      throw new Error('401 invalid x-api-key')
    }
    const report = await runSummaryJob(p.ctx, p.tc.resolver, { provider })
    expect(report.failed).toBe(3)
    expect(report.error).toContain('401 invalid x-api-key')
    expect(summaryCandidates(p.ctx)).toHaveLength(report.candidates)
  })

  test('a file changed since it was indexed is skipped until it is re-indexed', async () => {
    p = await createSampleProject(undefined, { config: summariesConfig() })
    await p.write(
      'src/lib/math.ts',
      `${await Bun.file(join(p.root, 'src/lib/math.ts')).text()}\n`,
    )
    const provider = fakeProvider()
    await runSummaryJob(p.ctx, p.tc.resolver, { provider })
    expect(
      provider.prompts.some((pr) => pr.user.includes('File: src/lib/math.ts')),
    ).toBe(false)
  })

  test('a missing key is reported before any call, but only for the cloud endpoint', () => {
    const summaries = (options: Record<string, unknown>) =>
      ConfigSchema.parse({ addons: { summaries: options } }).addons.summaries
    expect(() => createSummaryProvider(summaries({}), {})).toThrow(
      'IDXR_ANTHROPIC_API_KEY is not set',
    )
    expect(() =>
      createSummaryProvider(
        summaries({ provider: 'openai', api_key_env: 'MY_KEY' }),
        {},
      ),
    ).toThrow('MY_KEY is not set')
    const local = createSummaryProvider(
      summaries({
        provider: 'openai',
        base_url: 'http://localhost:11434/v1',
        model: 'qwen',
      }),
      {},
    )
    expect(local.model).toBe('qwen')
  })
})

describe('write_to_source', () => {
  test('inserts doc comments once, re-indexes, and leaves nothing to regenerate', async () => {
    p = await createSampleProject(undefined, {
      config: summariesConfig({ write_to_source: true }),
    })
    const report = await runSummaryJob(p.ctx, p.tc.resolver, {
      provider: fakeProvider({ Calc: 'Keeps a running total.' }),
    })
    expect(report.written).toContain('src/lib/math.ts')
    const text = await Bun.file(join(p.root, 'src/lib/math.ts')).text()
    expect(text).toContain(
      '/** Does the mul work. */\nexport default function mul',
    )
    expect(text).toContain('/** Keeps a running total. */\nexport class Calc')
    expect(text.match(/Adds two numbers/g)).toHaveLength(1)
    const mul = p.ctx.store.symbolsByName('mul')[0]!
    expect(mul.docstring).toBe('Does the mul work.')
    expect(summaryCandidates(p.ctx)).toEqual([])
  })

  test('block, line and body-string styles; a comment already above is never doubled', () => {
    const ts = insertDocComments(
      [
        '// existing',
        'export function a() {}',
        '',
        '  function b() {',
        '  }',
      ].join('\n'),
      { style: 'block', open: '/**', close: '*/' },
      [
        {
          symbol: { name: 'a', startLine: 2, nameLine: 2, endLine: 2 },
          text: 'Does a.',
        },
        {
          symbol: { name: 'b', startLine: 4, nameLine: 4, endLine: 5 },
          text: 'Ends */ early.',
        },
      ],
    )
    expect(ts.skipped.map((s) => s.reason)).toEqual([
      'a comment is already directly above',
    ])
    expect(ts.text).toContain('  /** Ends * / early. */\n  function b() {')

    const go = insertDocComments(
      'func Run() {\n}\n',
      { style: 'line', prefix: '//' },
      [
        {
          symbol: { name: 'Run', startLine: 1, nameLine: 1, endLine: 2 },
          text: 'Starts the server. '.repeat(8).trim(),
        },
      ],
    )
    expect(go.text.split('\n').filter((l) => l.startsWith('// ')).length).toBe(
      2,
    )

    const py = insertDocComments(
      [
        'class A:',
        '    def run(',
        '        self,',
        '    ) -> None:',
        '',
        '        go()',
        '    def one(self): return 1',
      ].join('\n'),
      { style: 'body-string', quote: '"""' },
      [
        {
          symbol: { name: 'run', startLine: 2, nameLine: 2, endLine: 6 },
          text: 'Runs it.',
        },
        {
          symbol: { name: 'one', startLine: 7, nameLine: 7, endLine: 7 },
          text: 'Returns one.',
        },
      ],
    )
    expect(py.text).toContain(
      '    ) -> None:\n        """Runs it."""\n\n        go()',
    )
    expect(py.skipped.map((s) => s.reason)).toEqual([
      'body not found (one-line definition?)',
    ])
  })
})

describe('summary request formats', () => {
  test('presets give lazy configs a working endpoint, model and key variable', async () => {
    const seen: { path: string; model: string; auth: string | null }[] = []
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as { model: string }
        seen.push({
          path: new URL(request.url).pathname,
          model: body.model,
          auth: request.headers.get('authorization'),
        })
        return Response.json({ choices: [{ message: { content: 'Ok.' } }] })
      },
    })
    const summaries = (options: Record<string, unknown>) =>
      ConfigSchema.parse({ addons: { summaries: options } }).addons.summaries
    try {
      expect(() =>
        createSummaryProvider(summaries({ provider: 'gemini' }), {}),
      ).toThrow('IDXR_GEMINI_API_KEY is not set')
      expect(
        createSummaryProvider(summaries({ provider: 'gemini' }), {
          IDXR_GEMINI_API_KEY: 'g',
        }).model,
      ).toBe('gemini-3-flash-preview')
      // Ollama needs no key; only its endpoint is moved to the stand-in here.
      const ollama = createSummaryProvider(
        summaries({ provider: 'ollama', base_url: `${server.url.href}v1` }),
        {},
      )
      expect(await ollama.generate({ system: 'S', user: 'U' })).toBe('Ok.')
      expect(seen).toEqual([
        { path: '/v1/chat/completions', model: 'qwen2.5-coder', auth: null },
      ])
    } finally {
      server.stop(true)
    }
  })

  test('anthropic and openai formats send the system prompt separately, with the key from the named variable', async () => {
    const seen: { path: string; body: any; headers: Record<string, string> }[] =
      []
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname
        seen.push({
          path,
          body: await request.json(),
          headers: Object.fromEntries(request.headers),
        })
        if (path === '/v1/messages')
          return Response.json({
            stop_reason: 'end_turn',
            content: [
              { type: 'thinking', thinking: '' },
              { type: 'text', text: ' Loads it. ' },
            ],
          })
        return Response.json({
          choices: [{ message: { content: ' Loads it. ' } }],
        })
      },
    })
    const base_url = `${server.url.href}v1`
    const summaries = (options: Record<string, unknown>) =>
      ConfigSchema.parse({
        addons: { summaries: { base_url, model: 'm', ...options } },
      }).addons.summaries
    try {
      const claude = createSummaryProvider(summaries({}), {
        IDXR_ANTHROPIC_API_KEY: 'k1',
      })
      expect(await claude.generate({ system: 'S', user: 'U' })).toBe(
        'Loads it.',
      )
      expect(seen[0]!.path).toBe('/v1/messages')
      expect(seen[0]!.body).toEqual({
        model: 'm',
        max_tokens: 2048,
        system: 'S',
        messages: [{ role: 'user', content: 'U' }],
      })
      expect(seen[0]!.headers['x-api-key']).toBe('k1')
      expect(seen[0]!.headers['anthropic-version']).toBe('2023-06-01')

      const chat = createSummaryProvider(
        summaries({ provider: 'openai', api_key_env: 'MY_KEY' }),
        {
          MY_KEY: 'k2',
        },
      )
      expect(await chat.generate({ system: 'S', user: 'U' })).toBe('Loads it.')
      expect(seen[1]!.path).toBe('/v1/chat/completions')
      expect(seen[1]!.body).toEqual({
        model: 'm',
        messages: [
          { role: 'system', content: 'S' },
          { role: 'user', content: 'U' },
        ],
      })
      expect(seen[1]!.headers.authorization).toBe('Bearer k2')
    } finally {
      server.stop(true)
    }
  })

  test('a Claude refusal is no answer', async () => {
    const server = Bun.serve({
      port: 0,
      fetch: () => Response.json({ stop_reason: 'refusal', content: [] }),
    })
    try {
      const claude = createSummaryProvider(
        ConfigSchema.parse({
          addons: { summaries: { base_url: server.url.href } },
        }).addons.summaries,
        {},
      )
      expect(await claude.generate({ system: 'S', user: 'U' })).toBeNull()
    } finally {
      server.stop(true)
    }
  })
})
