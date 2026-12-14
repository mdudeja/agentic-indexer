import { afterEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { hoverText, namePosition } from 'src/addons/lsp/LspManager'
import { ConfigSchema } from 'src/config/schema'
import { runTool } from 'src/tools'
import { readTool } from 'src/tools/read'
import { referencesTool } from 'src/tools/references'
import {
  createSampleProject,
  type SampleProject,
} from '../helpers/sampleProject'

const FAKE_LSP = join(import.meta.dir, '..', 'helpers', 'fakeLsp.ts')

/** Config with language servers on, every TS file served by the fake server. */
function lspConfig(log?: string) {
  const command = ['bun', FAKE_LSP]
  if (log) process.env.FAKE_LSP_LOG = log
  return {
    addons: ConfigSchema.parse({
      addons: {
        lsp: {
          enabled: true,
          servers: { typescript: { command } },
          request_timeout_ms: 5000,
        },
      },
    }).addons,
  }
}

let p: SampleProject | undefined
afterEach(async () => {
  await p?.cleanup()
  p = undefined
  delete process.env.FAKE_LSP_LOG
})

describe('precise references (LSP add-on)', () => {
  test('compares the server with the index: confirmed, same-name and server-only', async () => {
    p = await createSampleProject(undefined, { config: lspConfig() })
    const out = await runTool(referencesTool, p.tc, {
      target: 'src/lib/math.ts#add',
      precise: true,
      text_mentions: false,
    })
    const section = out.slice(out.indexOf('Language server'))
    expect(section).toStartWith('Language server (bun):')
    expect(section).toMatch(/Confirms (\d+) of \1 linked usages/)
    // The fake matches words, so it also "finds" the import lines (covered) and the
    // unrelated `add` in other.ts (a same-name usage it confirms).
    expect(section).toContain('same-name ones')
  })

  test('edits reach the server: other open documents are re-synced when the index sees them change', async () => {
    p = await createSampleProject(undefined, { config: lspConfig() })
    const main = {
      target: 'src/app.ts#main',
      precise: true,
      text_mentions: false,
    }
    await runTool(referencesTool, p.tc, main)
    // Opens math.ts in the server; the next query is about app.ts, so only the change
    // notification can bring the server's copy of math.ts up to date.
    await runTool(referencesTool, p.tc, {
      ...main,
      target: 'src/lib/math.ts#add',
    })
    const source = await Bun.file(join(p.root, 'src/lib/math.ts')).text()
    await p.write(
      'src/lib/math.ts',
      `${source}import { main } from '../app'\nexport const viaMain = main()\n`,
    )
    const after = await runTool(referencesTool, p.tc, main)
    expect(after).toContain('src/lib/math.ts:23  call [viaMain]')
    expect(after).toMatch(/Confirms (\d+) of \1 linked usages/)
    expect(after).not.toContain('not reported by the server')
  })

  test('read with precise adds the type from the server', async () => {
    p = await createSampleProject(undefined, { config: lspConfig() })
    const out = await runTool(readTool, p.tc, {
      target: 'src/lib/math.ts#add',
      precise: true,
    })
    expect(out.split('\n').slice(1, 3)).toEqual([
      'Type (bun):',
      '  function add',
    ])
  })

  test('without a server the answer is the index alone, with a footer saying why', async () => {
    p = await createSampleProject()
    const out = await runTool(referencesTool, p.tc, {
      target: 'src/lib/math.ts#add',
      precise: true,
    })
    expect(out).not.toContain('Language server')
    expect(out).toContain(
      'Precise references unavailable: language servers are off (set addons.lsp.enabled in config.json)',
    )
  })

  test('a server that cannot start is reported, not thrown', async () => {
    const config = lspConfig()
    config.addons.lsp.servers.typescript = { command: ['idxr-no-such-server'] }
    p = await createSampleProject(undefined, { config })
    const out = await runTool(readTool, p.tc, {
      target: 'src/lib/math.ts#add',
      precise: true,
    })
    expect(out).toContain(
      'Type information unavailable: idxr-no-such-server failed',
    )
  })
})

describe('LSP helpers', () => {
  test('namePosition finds the name nearest the indexed column, as a UTF-16 offset', () => {
    const text = 'const é = 1\nexport function add(add: number) {}\n'
    expect(
      namePosition(text, { name: 'add', nameLine: 2, nameCol: 17 }),
    ).toEqual({ line: 1, character: 16 })
    expect(
      namePosition(text, { name: 'missing', nameLine: 2, nameCol: 1 }),
    ).toBeNull()
  })

  test('hoverText flattens markup, marked strings and arrays without fences', () => {
    expect(
      hoverText({ kind: 'markdown', value: '```ts\nconst a: number\n```' }),
    ).toBe('const a: number')
    expect(hoverText(['plain', { language: 'go', value: 'func F()' }])).toBe(
      'plain\nfunc F()',
    )
    expect(hoverText(undefined)).toBe('')
  })
})
