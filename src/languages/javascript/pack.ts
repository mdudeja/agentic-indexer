import ecma from '../_shared/ecma.scm' with { type: 'text' }
import jsx from '../_shared/jsx.scm' with { type: 'text' }
import { ecmaHooks } from '../_shared/ecmaHooks'
import type { LanguagePack } from '../types'
import javascript from './javascript.scm' with { type: 'text' }

/** JavaScript, including JSX syntax in `.js` files (the grammar parses both). */
export const javascriptPack: LanguagePack = {
  id: 'javascript',
  extensions: ['js', 'mjs', 'cjs'],
  grammar: 'javascript',
  queries: [ecma, javascript, jsx],
  ...ecmaHooks,
}

/** `.jsx` files: the JavaScript pack under its own id. */
export const jsxPack: LanguagePack = {
  id: 'jsx',
  extends: 'javascript',
  extensions: ['jsx'],
  grammar: 'javascript',
  queries: [],
}
