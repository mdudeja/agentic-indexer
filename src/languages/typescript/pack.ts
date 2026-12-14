import ecma from '../_shared/ecma.scm' with { type: 'text' }
import jsx from '../_shared/jsx.scm' with { type: 'text' }
import { blankTypeOnlyStarExports, ecmaHooks } from '../_shared/ecmaHooks'
import type { LanguagePack } from '../types'
import typescript from './typescript.scm' with { type: 'text' }

/**
 * TypeScript. It does not extend the JavaScript pack: the JavaScript query includes JSX
 * patterns, which do not compile against the TypeScript grammar. Both share
 * `_shared/ecma.scm` and `ecmaHooks` instead.
 */
export const typescriptPack: LanguagePack = {
  id: 'typescript',
  extensions: ['ts', 'mts', 'cts'],
  grammar: 'typescript',
  queries: [ecma, typescript],
  ...ecmaHooks,
  normalizeSource: blankTypeOnlyStarExports,
  revision: 1,
}

/** TSX: TypeScript plus JSX references. */
export const tsxPack: LanguagePack = {
  id: 'tsx',
  extends: 'typescript',
  extensions: ['tsx'],
  grammar: 'tsx',
  queries: [jsx],
}
