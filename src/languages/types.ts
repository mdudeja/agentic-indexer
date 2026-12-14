import type { Node } from 'web-tree-sitter'
import type { SupportedLanguage } from 'tree-sitter-wasm'
import type { ImportFact } from 'src/store/schema'

/** How a language attaches documentation to a declaration. */
export type DocstringStyle =
  | /** Comments directly above the declaration (`/** */ `, ` //`, `///`, `#`). */
  | 'preceding-comment'
  /** A string literal as the first statement of the body (Python). */
  | 'body-string'

/** How a generated doc comment is written into source (`addons.summaries.write_to_source`). */
export type DocCommentStyle =
  /** `/** text *\/` above the declaration. */
  | { style: 'block'; open: string; close: string }
  /** `// text`, `/// text` or `# text` above the declaration. */
  | { style: 'line'; prefix: string }
  /** A string literal as the first statement of the body (Python). */
  | { style: 'body-string'; quote: string }

export type { ResolvedImport } from 'src/core/extractor'
import type { ResolvedImport } from 'src/core/extractor'

export type ResolveImportContext = {
  /** Absolute workspace root. */
  root: string
  /** Workspace-relative path of the importing file. */
  fromPath: string
}

/** Context handed to hooks that need the declaration's surroundings. */
export type DeclarationContext = {
  /** The node captured as `@definition.*`. */
  node: Node
  name: string
  kind: string
  /** Qualified name of the enclosing stored symbol, if any. */
  parent: string | null
  /** Kind of the enclosing stored symbol, if any. */
  parentKind: string | null
}

/**
 * A language pack: data first, hooks only where a language needs them.
 *
 * Capture vocabulary understood by the generic extractor (`core/extract.ts`):
 * - `@definition.<kind>` with `@name`: a declaration of `<kind>` (function, method, class, ...).
 * - `@reference.<kind>` with `@name` and optional `@qualifier`: a use (call, new, type, jsx,
 *   inherit, env, throw, read; upstream aliases such as `class` or `implementation` are
 *   mapped). `read` (a value use) is kept only when the file binds the name itself (an import
 *   or a top-level declaration), the qualifier is an import, or `keepRead` accepts it.
 * - When several patterns capture the same name node, the earliest pattern in the query wins.
 * - `@import.source` with optional `@import.name` + `@import.alias`, `@import.default`,
 *   `@import.namespace` or `@import.wildcard`: one import binding (none: a side-effect import).
 * - `@reexport.source` with optional `@reexport.name` + `@reexport.alias`: one re-export.
 *   Without a name it is `export * from`.
 * - `@export.name`: a local name exported elsewhere in the file (`export { a, b as c }`).
 * - `@local.name`: a name bound locally (parameter, local variable); see `freeReadScopes`.
 */
export type LanguagePack = {
  id: string
  /** Lower-case extensions without the dot. */
  extensions: string[]
  /** Grammar name in `tree-sitter-wasm`. */
  grammar: SupportedLanguage
  /** Pack whose query sources come first and whose hooks are inherited. */
  extends?: string
  /** Query sources (contents of `.scm` files), appended after the parent's. */
  queries: string[]
  /** True for packs built from upstream `tags.scm` only: definitions and references, nothing else. */
  baseline?: boolean
  /** Bump when a helper called by a hook changes. Queries, settings and hook source are versioned automatically. */
  revision?: number
  docstringStyle?: DocstringStyle
  /** How generated summaries are written back into source. Absent: they stay in the index only. */
  docComment?: DocCommentStyle
  /** Node types that wrap a declaration (`export_statement`, `decorated_definition`, ...). Docstrings and exports are looked up on the outermost wrapper. */
  declarationWrappers?: string[]
  /** Node types that open a local scope; variable-like definitions inside them are locals and are not stored. */
  localScopes?: string[]
  /** Node types inside which no references are recorded (import statements, export lists, use declarations). */
  ignoreRefsIn?: string[]
  /** Extra rule for keeping a `read` reference whose name the file does not bind itself, e.g. Go's capitalised members such as `deps.Store.Changed`. */
  keepRead?(name: string): boolean
  /**
   * For languages where a bare name can refer to a declaration in another file without an
   * import (Go packages): the node types (functions) that `@local.name` captures bind names
   * in. A bare `read` that no enclosing one binds is a package-level name and is kept; one
   * that is bound (a parameter, `x := ...`) is a local and is dropped. A local bound anywhere
   * in a function hides a package-level name of the same name in the whole function.
   */
  freeReadScopes?: string[]
  /** `directory` when files in one directory share top-level names without imports (Go packages). Query-time only. */
  packageScope?: 'directory'
  /** Owner of a declaration that is not nested inside its owner's node (Go receivers, Rust `impl` blocks): the owner's name, used as parent. */
  ownerOf?(node: Node): string | null
  /**
   * Rewrites syntax the grammar does not parse into equivalent syntax it does, keeping the
   * text length identical so every position stays valid (e.g. `export type *` → `export *`
   * padded with spaces). Use sparingly; prefer a newer grammar when one exists.
   */
  normalizeSource?(text: string): string
  /** Decides whether a declaration is visible outside its file. Default: false. */
  isExported?(declaration: DeclarationContext): boolean
  /** Collects imports itself instead of using `@import.*` captures (Go, Rust). */
  collectImports?(root: Node): ImportFact[]
  /** Resolves an import specifier at query time. */
  resolveImport?(specifier: string, ctx: ResolveImportContext): ResolvedImport
}
