import type { Config } from 'src/config/schema'
import { createToolContext, type ToolContext } from 'src/tools'
import { defaultRegistry } from 'src/languages'
import { ensureFresh } from 'src/core/freshness'
import { createTempIndex, type TempIndex } from './tempIndex'

/**
 * A small TypeScript project exercising every resolution path: named, aliased, default and
 * namespace imports, re-export chains (`export *` and `export { x as y }`), a same-name local
 * function in another file, member calls through `this`, and a test file.
 */
export const SAMPLE_FILES: Record<string, string> = {
  'tsconfig.json': JSON.stringify({
    compilerOptions: {
      moduleResolution: 'bundler',
      baseUrl: '.',
      paths: { '@/*': ['src/*'] },
    },
  }),
  'src/lib/math.ts': [
    '/** Adds two numbers. */',
    'export function add(a: number, b: number): number {',
    '  return a + b',
    '}',
    '',
    'export const PI = 3.14',
    '',
    'export default function mul(a: number, b: number): number {',
    '  return a * b',
    '}',
    '',
    'export class Calc {',
    '  total = 0',
    '  plus(n: number): Calc {',
    '    this.total = add(this.total, n)',
    '    return this.reset()',
    '  }',
    '  reset(): Calc {',
    '    return this',
    '  }',
    '}',
    '',
  ].join('\n'),
  'src/lib/index.ts': [
    "export * from './math'",
    "export { add as sum } from './math'",
    '',
  ].join('\n'),
  'src/app.ts': [
    "import { add, Calc, sum } from './lib'",
    "import mul from '@/lib/math'",
    "import * as m from './lib/math'",
    "import { readFileSync } from 'node:fs'",
    '',
    'export function main(): number {',
    '  const calc = new Calc()',
    '  calc.plus(1)',
    "  readFileSync('x')",
    '  return add(1, 2) + mul(2, 3) + m.PI + sum(1, 1)',
    '}',
    '',
  ].join('\n'),
  'src/other.ts': [
    'function add(x: number): number {',
    '  return x',
    '}',
    '',
    'export const value = add(1)',
    '',
  ].join('\n'),
  'src/app.test.ts': ["import { main } from './app'", '', 'main()', ''].join(
    '\n',
  ),
  'README.md': '# Sample\n\nCall `add` to add numbers.\n',
}

export type SampleProject = TempIndex & { tc: ToolContext }

/** The sample project, indexed with the real language packs. */
export async function createSampleProject(
  files: Record<string, string> = SAMPLE_FILES,
  options: { config?: Partial<Config> } = {},
): Promise<SampleProject> {
  const index = await createTempIndex(files, {
    git: true,
    extractor: defaultRegistry(),
    config: options.config,
  })
  await ensureFresh(index.ctx, 'repo')
  const tc = createToolContext(index.ctx)
  return {
    ...index,
    tc,
    cleanup: async () => {
      await tc.addons.stop()
      await index.cleanup()
    },
  }
}
