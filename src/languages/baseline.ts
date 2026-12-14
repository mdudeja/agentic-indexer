import type { SupportedLanguage } from 'tree-sitter-wasm'
import type { LanguagePack } from './types'

/**
 * Languages indexed with the upstream `tags.scm` shipped in `tree-sitter-wasm`: definitions
 * and references only, no imports, exports or import resolution. Upstream languages left out
 * have an empty or unusable `tags.scm` (bibtex, svelte, sln), or one that does not compile in
 * web-tree-sitter (commonlisp uses PCRE-only regex syntax).
 */
const BASELINE_EXTENSIONS: [SupportedLanguage, string[]][] = [
  ['c', ['c', 'h']],
  ['cpp', ['cpp', 'cc', 'cxx', 'hpp', 'hh', 'hxx']],
  ['c_sharp', ['cs']],
  ['java', ['java']],
  ['ruby', ['rb']],
  ['php', ['php']],
  ['lua', ['lua']],
  ['elixir', ['ex', 'exs']],
  ['elm', ['elm']],
  ['dart', ['dart']],
  ['scala', ['scala', 'sc']],
  ['swift', ['swift']],
  ['ocaml', ['ml']],
  ['ocaml_interface', ['mli']],
  ['r', ['r']],
  ['solidity', ['sol']],
  ['gleam', ['gleam']],
  ['d', ['d']],
  ['fortran', ['f90', 'f95', 'f03', 'f08']],
  ['nix', ['nix']],
  ['racket', ['rkt']],
  ['elisp', ['el']],
]

export const BASELINE_PACKS: LanguagePack[] = BASELINE_EXTENSIONS.map(
  ([grammar, extensions]) => ({
    id: grammar,
    extensions,
    grammar,
    queries: [],
    baseline: true,
    docstringStyle: 'preceding-comment',
  }),
)
