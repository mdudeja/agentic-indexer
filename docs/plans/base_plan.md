# Agentic Indexer v2: a verifiable index with a smaller core

## Context

The indexer exists so agents (and people) can navigate a codebase without reading every file. In practice agents still fall back to grep/sed because the index does not match the code. Measured against `../../ECN/unHussle` (repo nearly unchanged since its last index, so these are indexer faults):

| Finding | Evidence | Root cause |
|---|---|---|
| Whole UI layer invisible | 115/115 `.tsx` files and the `.js` file have 0 symbols, imports, calls; 135 of 1048 exported declarations missing | `TreeSitterIndexer.loadLanguage` looks for `queries/<lang>/tags.scm`; only `typescript` and `python` exist. `extractSymbols` returns empty with no error and the file is still recorded as indexed |
| "Who uses X" incomplete | 1619 of 2381 using-files found (68%); 18% via a resolved link; 118 of 762 sampled symbols get nothing | Cross-file calls resolve to an import row, not the target symbol; lookup falls back to `callee_name` matching; only calls are tracked (no type, JSX, callback uses) |
| Stale rows in "fresh" files | 17 symbols at wrong lines in files whose hash matches; hundreds of `database is locked` | `IndexPipeline.runOnFile` saves the file hash before symbols, not in one transaction; no `busy_timeout`; every `serve` process runs its own watcher (duplicate work at the same millisecond) |
| Symbols never updated | — | `SymbolRepository.upsert` skips rows whose id (hash of name/kind/line/col/signature) already exists, so `end_line`, parent, docstring go stale; `upsert([])` is a no-op so emptied files keep symbols |
| No reconcile with disk | 6 deleted files still indexed; 45 fonts/images indexed as `unknown` (732k "tokens") | Watcher uses `ignoreInitial`, nothing diffs disk vs DB at startup or query time; no binary/size filter |
| Tools push agents away | no text search; semantic mode errors when embedder is off; ambiguity returns an error; 2705 local `const`s pollute symbol search | Tool design |
| Costly to extend | ~4,000 lines and 10 steps per language; LSP hover-string parsing; fixed `Bun.sleep` waits | Imperative per-language adapters, resolvers, enhancers |

Decisions taken with the user: **replace the core**, **redesign the tool surface freely**, **LLM docstrings and embeddings become optional add-ons, off by default** (writing docstrings into source stays available as an opt-in), **first-class languages: Go, Rust, JS/TS/JSX/TSX, Python**, **v2 is a new repository built from scratch** (`agentic_indexer_v2`). The old project (`../agentic_indexer_mcp`, "v1") is a read-only reference: it is not patched, and only the modules listed under *Reused from v1* are copied over.

## Design principles

1. **The index is a cache of the working tree, verified on every query.** A tool never answers from a row it has not checked against disk.
2. **Store per-file facts only; resolve cross-file links at query time.** Re-indexing one file can then never leave another file's data wrong.
3. **One atomic replace per file.** Delete and re-insert all rows for a file plus its `files` row in a single transaction.
4. **A language is data, not code.** A query file plus a small manifest; optional hooks only where a language needs them.
5. **Fail loudly, degrade visibly.** Missing language support or parse errors show up in `status` and as a footer on affected answers; text search always works.
6. **Enrichment never blocks.** LSP, LLM summaries and embeddings are optional layers on top.

## Target architecture

```
src/
  core/        inventory.ts  freshness.ts  indexFile.ts  extract.ts  resolve.ts  doctor/
  languages/   index.ts (registry)  <lang>/{pack.ts, <lang>.scm}   (fixtures: tests/languages/fixtures/<lang>/)
               _shared/resolvers/   (import resolvers reused from v1)
  store/       schema.ts  IndexStore.ts (file-scoped writes, read queries)
  tools/       search.ts outline.ts read.ts references.ts graph.ts map.ts status.ts
  server/      registers tools/* over MCP          index.ts: same tools as CLI commands
  addons/      lsp/  summaries/  embeddings/       (optional)
  watcher/     marks files dirty; one leader per workspace
```

### Store (SQLite, schema-versioned cache)
- `meta(schema_version, extractor_version, settings_fingerprint)`. On mismatch the index tables are dropped and rebuilt (a full rebuild without LSP takes seconds). The settings fingerprint covers config that changes what is stored (`max_file_bytes`). Plain `bun:sqlite`, no ORM. Drizzle was dropped after Phase 2: without its migrations it only added a second schema declaration and per-call query building, and a third of the store was raw SQL anyway. Each table is declared once with a small helper (`store/table.ts`) that derives the DDL, the row type, a camelCase select list and the insert statement. There are no migrations. `tool_usage` and `watcher` are kept across rebuilds.
- Location: `<workspace>/.agentic/indexer/index.db`, or `$IDXR_DATA_DIR/index.db` to keep a workspace untouched. The data directory is always excluded from the inventory and the watcher.
- `files(path, size, mtime_ms, hash, language, status, error, line_count, indexed_at)` with `status ∈ indexed | text_only | parse_error | skipped`.
- `symbols(file_path, name, qualified_name, kind, parent, start_line, end_line, name_line, name_col, signature, docstring, exported)`. Only module-level declarations, type/class members and nested functions; local variables are not stored. Symbols are addressed by a readable handle `path#Qualified.name`.
- `refs(file_path, name, kind, qualifier, line, col, enclosing_symbol)` with `kind ∈ call | new | type | jsx | inherit | env | throw | read`. Replaces `call_sites`, `call_edges`, `exceptions`, `env_vars`.
  - `read` (added in Phase 3) is a value use: callbacks, arguments, JSX props, `pkg.Const`. Without it, usage recall stays near v1's level.
  - A `read` ref is stored only when the file binds the name (an import or a top-level declaration), or its qualifier is an import, which keeps the volume small (unHussle: 27.6k refs).
- `imports(file_path, local_name, imported_name, source_module, kind, line)`, one row per binding, including re-exports (`kind ∈ named | default | namespace | glob | side_effect | reexport | reexport_all | reexport_namespace | module | dot`). There is **no `resolved_path` column**: where `./foo` points depends on other files (`foo.ts` may be added later), so storing it would break design principle 2. Imports are resolved at query time (see *Query-time resolution*).
- `symbols_fts` (FTS5 over split identifiers, signature, docstring, path) for ranked keyword search with no external service.
- `PRAGMA busy_timeout`, WAL, `BEGIN IMMEDIATE` per file. Writes are idempotent, so concurrent processes are harmless. The switch to WAL ignores `SQLITE_BUSY`, because SQLite does not run the busy handler for journal-mode changes. Without that, processes creating the store at the same moment intermittently failed with `database is locked`, and the concurrent-`index` test caught it.
- `dirty(path, seq)`: paths the watcher leader saw change. A consumer clears only the `(path, seq)` it processed, so a change during processing is never lost.
- `watcher(pid, started_at, heartbeat_at, ready)`: the single leader row (see Freshness).

### Freshness (`core/freshness.ts`)
- `ensureFresh(scope)` wraps every tool handler. File scope: stat, compare size+mtime, re-hash and re-index if changed. Repo scope: reconcile inventory vs `files` (add, change, delete).
  - **Deviation (Phase 4):** tool calls never skip the reconcile, even when the watcher leader reports clean. The `serve` end-to-end test showed why: an edit made milliseconds before a query is not yet a dirty mark (inotify latency plus the debounce), so trusting the leader answered from a stale row and broke principle 1.
  - The reconcile is a `git ls-files` plus a stat per file: 4–6 ms with nothing changed on unHussle (554 files) and volunteer_management (395 files).
  - Dirty marks are still written and trusted, but only by the watcher's own pre-warm passes (`trustWatcher`). Their value is that the tool's reconcile rarely finds anything to re-index.
  - If very large repos need it, the reconcile could compare directory mtimes before listing files.
- Inventory (`core/inventory.ts`, built in Phase 1) from `git ls-files -co --exclude-standard` via `Bun.spawn`, falling back to a directory walk that honours nested `.gitignore` files through the `ignore` package; config `ignore_patterns` (gitignore syntax) applied on top. Symlinks are not followed. Binary (NUL sniff) and oversized files are recorded as `skipped`.
- Large backlogs (branch switch) are indexed within a time budget; the answer carries a footer naming pending files, which are covered by text search meanwhile.
- Size+mtime is trusted only outside a 2 s "racy" window before the last index time (git's rule), so a same-size edit in the same mtime tick is still caught by re-hashing. A new mtime with an unchanged hash only updates the stat.
- Watcher (`src/watcher/`, chokidar 6): one leader per workspace. Leadership is the `watcher` row in the store, claimed inside `BEGIN IMMEDIATE` when it is vacant, its pid is dead, or its heartbeat is older than 3 intervals (`IDXR_WATCHER_HEARTBEAT_MS`, default 5 s). This replaces the lock file planned originally: taking over a stale lock file needs an unlink plus a create, and two processes can race there, while SQLite's write lock makes the takeover atomic.
  - The leader only marks changed paths in `dirty` (debounced) and pre-warms with `ensureFresh('repo')`.
  - It sets `ready` once its initial full reconcile is done. From then on, repo-scope `ensureFresh` in any process processes only dirty marks. A deleted directory expands to its indexed files, and a changed `.gitignore` forces a full reconcile.
  - Without a live, ready leader every repo-scope call does a full reconcile (about 10 ms on unHussle).
  - A watcher error (e.g. inotify limit) makes the process resign and stop trying to lead, so it never claims the tree is clean.
  - Followers retry leadership on every heartbeat tick. There are no sleeps; waiting happens on events and timers only.

### Languages (`src/languages/<lang>/`)
- Query files use the standard tree-sitter vocabulary (`@definition.*`, `@reference.*`, `@name`) plus `@import.*`, `@reexport.*` and `@export.name`. The full vocabulary is documented on `LanguagePack` in `src/languages/types.ts` and in AGENTS.md.
- Baseline packs (`src/languages/baseline.ts`) use the upstream `tree-sitter-wasm/out/<lang>/tags.scm` with no code. 22 languages get definitions and references this way: c, cpp, c_sharp, java, ruby, php, lua, elixir, elm, dart, scala, swift, ocaml (+ interface), r, solidity, gleam, d, fortran, nix, racket, elisp. Common Lisp is left out because its upstream query uses PCRE-only regex syntax that does not compile in web-tree-sitter. Upstream `@reference.class` maps to `type`, and `implementation` to `inherit`.
- Upstream query files are thin and must not be relied on for first-class languages:
  - `typescript/tags.scm` and `tsx/tags.scm` (23 lines each) only cover TS-specific syntax (interfaces, signatures, type references); upstream they inherit from `javascript`. Alone they capture no calls and miss plain functions.
  - `python/tags.scm` (14 lines) has no methods, imports, docstrings or member references.
  - No upstream file has `@import.*` / `@export` captures.
  - So every first-class pack ships its own `tags.scm`, and upstream files serve only as baseline packs for other languages.
- `pack.ts`: a `LanguagePack` with `id`, `extensions`, `grammar`, `queries`, and optional settings and hooks: `extends`, `docstringStyle`, `declarationWrappers`, `localScopes`, `ignoreRefsIn`, `keepRead`, `ownerOf`, `isExported`, `collectImports`, `resolveImport`, `normalizeSource`, `revision`.
  - `extends` **concatenates query sources** (parent first) and inherits unset hooks.
  - **Deviation:** `typescript` does not extend `javascript`. The JavaScript grammar parses JSX, so the JS query contains JSX patterns, and those do not compile against the TypeScript grammar. The layout is:
    - `_shared/ecma.scm` holds patterns valid in both grammars, and `_shared/ecmaHooks.ts` the shared hooks;
    - `javascript` = ecma + javascript.scm + jsx.scm, and `jsx` extends `javascript`;
    - `typescript` = ecma + typescript.scm, and `tsx` extends `typescript` + jsx.scm.
  - `ownerOf` gives out-of-line members a parent (Go receivers, Rust `impl` blocks).
  - `collectImports` replaces captures where imports are not expressible as captures (Go import specs, Rust `use` trees).
  - `normalizeSource` is a length-preserving rewrite for syntax the bundled grammar lacks. It is used once: TS 5.0's `export type * from` becomes `export      * from`.
  - Every query is compiled lazily against its grammar. A pattern that fails to compile makes every file of that language a `parse_error` carrying the compile error, and the conformance test checks that every pack compiles.
  - A parse that needs error recovery still yields facts. The file stays `indexed`, with `files.error = "N syntax errors, first at L:C"`.
- `core/extract.ts`: one generic extractor. It maps query captures to rows, and finds parents and enclosing symbols by node containment. The rules:
  - **Earliest pattern wins** for a name node.
  - Declarations of the same node are siblings (`const { a, b } = x`).
  - **Locals** (`constant`/`variable` inside a local scope) are dropped.
  - **Docstrings** come from preceding comments (skipping attributes and decorators) or a body string (Python).
  - **Signatures** run up to the body.
  - Refs at a declaration name or an import binding are dropped. At one position the more specific kind wins (`read` < `type` < the rest).
- `resolveImport` hooks in `src/languages/_shared/resolvers/` return `file | directory | external | unresolved`.
  - The v1 resolvers were tied to v1's global state and result types, so their logic was ported rather than copied:
    - `ecma.ts`: v1's `TypescriptImportResolver` + `BunImportResolver`. It uses the nearest tsconfig/jsconfig with `extends`, `paths` and solution-style `references`, then `ts.resolveModuleName`, then `Bun.resolveSync` for assets and plain JS.
    - `python.ts`: the static part of v1's `PythonImportResolver`, covering relative imports and absolute imports from the root or `src/`. The `importlib` subprocess (`python_find_spec.py`) is dropped: it only told stdlib from packages, and query-time resolution would spawn a process per import.
  - New: `go.ts` (module path from the nearest `go.mod`) and `rust.ts` (`crate::`/`self::`/`super::`/crate-root paths to `x.rs` or `x/mod.rs`; trailing item segments are dropped).
  - `ChainedImportResolver` is not needed: each language has one resolver function with internal fallbacks. `TypescriptImportResolver` imports `typescript`, so `typescript` is a runtime dependency in v2 (a devDependency in v1). It is pinned to 5.9.x: TypeScript 7 is the native compiler and has no `resolveModuleName`/`sys` JS API.
- Conformance test: every first-class pack has fixtures and a golden `expected.json` in `tests/languages/fixtures/<lang>/` (test data stays out of `src/`); one shared test iterates all folders and checks every pack has a fixture.

### Query-time resolution (`core/resolve.ts`)
- Usages of a symbol = `refs` by name (and aliases from `imports`), each classified: **same file**, **imported** (binding resolves to the defining file, following re-export chains), **member by name**, or **name only**. Files without symbol support contribute labelled text matches.
- Import resolution runs here, through the pack's `resolveImport`, memoised per process by `(importing directory, specifier)`. The memo is invalidated when a freshness pass adds or removes files, or a tsconfig/go.mod/Cargo.toml changes. To find the importers of file X, only imports whose specifier could name X are resolved: last path segment or module name equals X's basename, or the directory name for index/mod/__init__ files.
- Callees = `call`/`new`/`jsx` refs inside a symbol. Each is resolved through, in order:
  - declarations visible from the caller (top-level, or nested in the caller's own chain; members of other types never match);
  - import bindings (named, default, namespace; re-exports followed);
  - the same Go package;
  - `this`/`self` members of the owner.
  Anything else is `external` (resolves outside the workspace) or `unresolved` (methods on local values). `graph` hides unresolved callees behind a count by default.
- Default exports are found by reading the declaration line (`export default …` or `export default Name`). There is no stored flag, so it stays a per-file fact.
- A namespace import (`import * as m`, a Go or Python module import) counts as an importer of a symbol only when a reference actually goes through it (`m.symbol`). Without this rule, every symbol of a module listed every namespace importer of that module.

### Tools (MCP and CLI share one implementation)
| Tool | Replaces | Behaviour |
|---|---|---|
| `search` | grep, find, `search_codebase` | `auto \| text \| regex \| symbol \| path`; live text search on disk (ripgrep if present, in-process otherwise); hits grouped by file with enclosing symbol; ranked candidates instead of ambiguity errors |
| `outline` | `read_code summary` | Signature skeleton of a file, directory or glob with line ranges, within a token budget |
| `read` | cat, sed, `read_code`, `inspect_symbol definition` | `path#Symbol`, `path:10-40` or a bare name; numbered lines read from disk |
| `references` | `inspect_symbol references`, `inspect_imports` | Definitions, usages by confidence, importers, inheritors |
| `graph` | `trace_code_graph`, `analyze_change_impact` | Callers/callees to depth N; impact mode lists affected files and tests |
| `map` | `explore_architecture` | Directory roles, entry points, top symbols by usage, per-language coverage |
| `analyze` | `analyze_quality` | Added in Phase 5: dead code by confidence, coupling (fan-in/out, directory edges and cycles), git hotspots |
| `status` | `audit_index` | Coverage, unparsed and pending files; `doctor` runs the deep check below |

Conventions: 1-based lines, `path:line` everywhere, truncation with counts, a trust footer only when something is degraded, MCP server `instructions` explaining when to use each tool. `analyze_quality` modes (dead code, coupling, hotspots) return later as an `analyze` tool built on `refs`.

### Add-ons (off by default)
- **LSP**: on-demand precise definition/references/type at query time. `LspClient.ts` is reused; the enhancer pipeline is removed.
- **Generated docstrings**: background job, never part of indexing. Providers in `src/indexer/docstrings/providers/` are reused. API keys come from env only and are no longer written into the config file.
  - Default: stored in the index only, keyed by symbol content hash.
  - `write_to_source: true` (opt-in): docstrings are inserted into the source file in the language's comment style (from the pack). Source then becomes the store: a deleted index is rebuilt with docstrings read back as ordinary comments, with no regeneration.
  - Write-back safety: one write per file, only if the file hash still equals the indexed hash, never for a symbol that already has a comment; the file then goes through the normal re-index path, so there is no regeneration loop. `formatComment.ts` and the insertion logic in `s3_docstring_generator.ts` are reused.
  - Eligibility filter before any LLM call: no existing docstring, not a test file, exported or longer than a few lines. (Today trivial test-file arrow functions are sent to the LLM.)
  - Prompt rework (current `buildPrompt` sees only the body, sets no length, and yields quoted or name-restating text):
    - system/user split; context = file path, enclosing symbol, signature, truncated body, names of a few callers from `refs`
    - rules: one sentence, about 25 words, starts with a verb, states purpose and anything non-obvious, does not restate the name or signature, plain text
    - model may answer `SKIP` for trivial symbols
    - output sanitizer: strip quotes and fences, reject multi-paragraph or over-length output
    - tests for prompt builder and sanitizer
- **Embeddings**: background job keyed by content hash, stored in the index; `OllamaEmbeddingGenerator` is reused.

### Reused from v1
Copied (and adapted to v2 paths and interfaces) from `../agentic_indexer_mcp`; nothing else is copied:

| v1 source | v2 destination |
|---|---|
| `src/indexer/resolvers/importResolvers/*`: resolution logic ported (TS/Bun, static Python); `python_find_spec.py` and `ChainedImportResolver` dropped | `src/languages/_shared/resolvers/` |
| `src/config/` loader and types (trimmed, validated with zod) | `src/config/` |
| `src/utils/logger`, `FileLogger` (without global state) | `src/utils/` |
| `src/utils/LspClient.ts` | `src/addons/lsp/` |
| `src/indexer/docstrings/providers/*`, `formatComment.ts`, insertion logic from `steps/s3_docstring_generator.ts` | `src/addons/summaries/` |
| `src/indexer/embedders/OllamaEmbeddingGenerator` | `src/addons/embeddings/` |
| `tsconfig.json`, `bunfig.toml`, `.prettierrc`, `.env.template` (`IDXR_*` vars) | repo root |

Not carried over: adapters, call-site and call-edge resolvers, enhancers, `callEdgeBuiltins`, pipeline `steps/`, the v1 repositories and tools, `drizzle_migrations/`, `AppStateManager` (v2 passes a `Workspace` explicitly). `FileManager.isPathIgnored` and `pathGlobs.ts` are replaced by the `ignore` package: v1 matched the first rule and depended on whether a path existed, while gitignore semantics require the last matching rule to win.

## Phases

1. **Scaffold and measure** (done)
   - Repo setup: dependencies added with `bun add` (`typescript` 5.9 as a runtime dependency, `zod`, `ignore`; `prettier` and `@types/bun` as dev dependencies; tree-sitter, MCP SDK and `sqlite-vec` arrive with the phase that needs them), `tsconfig.json`, `bunfig.toml`, CLI entry (`index.ts`), config (`<agentic dir>/indexer/config.json`, kept apart from v1's files), logger.
   - `core/inventory.ts`, moved here from Phase 2 because doctor needs it.
   - `doctor` in `core/doctor/`, written against the `IndexReader` interface (`types.ts`), with a v1 implementation (`v1Reader.ts`).
     - Checks: ghost files, files missing from the index, hash mismatches, symbols at the wrong line in fresh files, re-extract diffs (v2 only), source files without symbols, exported-declaration recall, usage recall vs word-boundary text search.
     - Ground truth comes from regex oracles (`oracles.ts`) that are independent of tree-sitter, so the extractor is never graded against itself.
     - It is the regression gate for every later phase.
   - v1 baselines on unHussle recorded in `docs/baselines.md`.
2. **Store and freshness** (done)
   - `store/` (schema, FTS helpers, `IndexStore`), `core/indexFile.ts` (atomic per-file replace), `core/freshness.ts`, `core/ignoreRules.ts` (shared gitignore semantics for the walk, the watcher and single-path checks; `git check-ignore` inside git), `watcher/` (leader election, dirty marks).
   - Extraction sits behind the `Extractor` interface (`core/extractor.ts`). Until Phase 3 the CLI uses `TEXT_ONLY_EXTRACTOR`, so every text file is `text_only`.
   - CLI: `index`, `watch`, and `doctor` on the v2 store (it refreshes first, as tools will; `--no-refresh` checks the stored state).
   - Doctor on unHussle: every freshness target is at 0. The symbol targets wait for Phase 3 (see `docs/baselines.md`).
3. **Language packs and generic extractor** (done): full packs with golden fixtures and import resolution for **TypeScript, TSX, JavaScript, JSX, Python, Go, Rust**, in that order (TS/TSX/JS first because unHussle's UI layer is where v1 fails most).
   - Result on unHussle: every target passes except usage recall (76.5%, v1 54.1%). The remaining gap is almost entirely word-boundary mentions that are not usages (object keys, strings, JSX text, comments, import path segments), which Phase 4's `references` reports as labelled text mentions. Details are in `docs/baselines.md`.
   - The same results hold on v1's repository and on this one (100% export recall, 0 files without symbols).
   - TS/TSX/JS/JSX and Python reuse the v1 import resolvers.
   - Go: new `resolveImport` hook mapping import paths to package directories via `go.mod` module path; export = capitalised name.
   - Rust: new hook for `use`/`mod` paths within a crate (`Cargo.toml`, `mod.rs`/file modules); export = `pub`. unHussle's `src-tauri` is the test bed.
   - Other upstream-tagged languages run as baseline packs (definitions and references, no import resolution).
4. **Resolution and tools** (done)
   - What's built:
     - `core/resolve.ts` (Resolver: symbol lookup, memoised import resolution, classified usages, callees and callers, importers, dependents);
     - `core/textSearch.ts` (ripgrep over the inventory's file list, or an in-process scan);
     - the seven tools in `src/tools/` around one `runTool`, which validates input, ensures freshness, adds the trust footer and records `tool_usage`;
     - the MCP server (`src/server/`, with `instructions`) and `serve`;
     - CLI parity: every tool is also a command, with flags generated from its zod schema.
   - Config changes while running:
     - `meta.inventory_fingerprint` (`ignore_patterns`) forces a full reconcile when it changes, even on the watcher's trusted path.
     - `serve` and `watch` watch `config.json`, reload it in the serial queue, and reopen (so rebuild) the store when a storage setting changed.
   - The doctor's v2 reader measures the `references` answer: linked usages and importing files count, and same-name-only references are reported separately.
   - The doctor's text side became module-aware, as agreed in review. A usage counts only when the file imports the defining module by name or as a namespace, or shares its Go package. Methods are excluded as targets.
   - Every doctor target passes on unHussle (usage recall 99.9%, v1 70.7%), volunteer_management (98.7%), this repo and v1's repo (both 100%).
   - Generated code (decided in review): it stays indexed and linked, because ignoring it hid the APIs hand-written code calls (sqlc queries) and made agents fall back to grep.
     - `generated_patterns` (config; defaults cover `**/generated/**`, `*.gen.*`, `*.pb.go`, `*_pb2.py`, `*.g.dart` and similar) only affects queries. Symbol lookup prefers hand-written code, `search` fills its limit from hand-written files first, and `outline`/`map` list generated code last. Answers tag it `(generated)`.
     - Changing the patterns never rebuilds the index.
     - Ignored code is not labelled at call sites. An unindexed target cannot be told apart from any other unresolved call, so such calls stay `unresolved`.
5. **Add-ons** (done): LSP on demand, summaries, embeddings, then `analyze`. Everything is off by default (`addons` in `config.json`), lives in `src/addons/`, and core indexing never waits for it.
   - **LSP** (`addons/lsp/`): `references` and `read` take `precise: true`.
     - `references` compares the server's answer with the index: usages it confirms, ones only it finds, and linked ones it does not report. JSX closing tags are left out, because the index records an element once, at its opening tag.
     - `read` adds the server's hover text (the type).
     - A server starts lazily per command, stays in step with the files `ensureFresh` saw change (`didChange` for open documents, `didChangeWatchedFiles` for the rest), and stops after `idle_shutdown_ms`.
     - Deviation: v1 waited for diagnostics by polling every 50 ms. v2 waits on events: the server has published diagnostics for the file and reports no work in progress (`$/progress`, rust-analyzer's `serverStatus`). Asking right after `didOpen` returned partial answers, because typescript-language-server loads the project asynchronously.
     - Deviation: each server takes `initialization_options`, and the defaults never build or download anything. rust-analyzer runs no build scripts, proc macros or `cargo check`; the TypeScript server acquires no typings. With rust-analyzer's defaults, the first trial ran unHussle's build scripts into its (gitignored) `target/`. A query tool must not execute project code as a side effect.
     - Measured cold: 1.8 s (TypeScript, this repo), 0.7 s (gopls, volunteer_management), 3.7 s (rust-analyzer, unHussle).
   - **Summaries** (`addons/summaries/`):
     - Each symbol stores `content_hash` (the hash of its declaration text, a per-file fact). Summaries live in a persistent `summaries` table keyed by it, so a rebuild or an unrelated edit never pays for regeneration. Rows for content no longer indexed are pruned after 30 days, so switching branches back and forth stays free.
     - The prompt, sanitizer and eligibility filter are as specified above; SKIP and rejected outputs are stored too, so they are never retried.
     - Summaries are shown in `outline` (marked "(summary)") and in semantic search results, and indexed in FTS.
     - `write_to_source` uses a new pack setting, `docComment` (block, line or body-string style), which stays out of the extraction version. Languages without it keep summaries in the index only.
     - Deviation (changed in review): one loader with two request formats instead of a provider class per vendor, and no SDK.
       - `provider` picks a preset: a request format plus default `base_url`, `model` and key variable. `anthropic` uses Claude's Messages API. `openai`, `gemini` (its OpenAI-compatible endpoint) and `ollama` (`/v1`, no key) use Chat Completions; `openai` with a `base_url` also covers OpenRouter and local servers.
       - `base_url`, `model` and `api_key_env` (the name of the environment variable holding the key) override the preset. The key is required only for the preset's own endpoint.
       - The default is `anthropic` with `claude-opus-5-5`. Claude stays in its native format: Anthropic presents its OpenAI-compatible endpoint as a way to try or compare Claude, not a full equivalent.
       - A first version used `@anthropic-ai/sdk` for Claude only. It was dropped because it was a large dependency for one request, and the only provider that differed from the rest.
       - Every request goes through `addons/http.ts`: 408/409/429 and 5xx are retried with exponential backoff, honouring `Retry-After`, and other errors fail at once.
     - A job stops after three consecutive API failures and reports why in `status`.
   - **Embeddings** (`addons/embeddings/`):
     - Deviation: vectors are keyed by the hash of the embedded text (kind, handle, signature, doc or summary, path) and the model, not by the content hash, so a new summary re-embeds exactly that symbol.
     - One request format, OpenAI's `/embeddings`, sent in batches. `provider` picks a preset with each vendor's cheapest model, since embedding needs no reasoning:
       - `ollama` (default): `nomic-embed-text`, local, no key;
       - `openai`: `text-embedding-3-small`;
       - `gemini`: `gemini-embedding-001`, through its OpenAI-compatible endpoint;
       - `voyage`: `voyage-3.5-lite`. Anthropic has no embeddings API and recommends Voyage, whose `/embeddings` matches OpenAI's.
       - `base_url`, `model` and `api_key_env` work as for summaries. Vectors are stored under `model@host`.
     - `search` mode `semantic` ranks by cosine similarity, brute force over the stored vectors: a few thousand per repository take milliseconds, so `sqlite-vec` was not needed.
   - **Running the jobs**:
     - The watcher leader runs enrichment in the background after each reconcile: summaries first (the embedded text includes them), then embeddings. Only the leader does this, so several `serve` processes never pay twice.
     - `enrich` runs the jobs once, and `--dry-run` counts the model calls. Full first runs: unHussle 631 summaries and 1,644 embeddings; volunteer_management 524 and 5,902; this repo 203 and 713.
   - **`analyze`**:
     - `dead`: top-level declarations with no linked users, split into not exported, exported, unlinked text mentions in other files, and same-name refs only. Names starting with `_`, conventional names and entry-point exports are excluded.
     - `coupling`: fan-in and fan-out from imports resolved now, directory edges at `depth` (default 3), and directory cycles.
     - `hotspots`: git commits × √lines, with importing files.
     - The text-mention group exists because of a gap found while testing: in Go, a lowercase package-level value used in a sibling file was not a ref, so it looked dead. That gap is now fixed in the Go pack (next bullet); the group still catches uses the index cannot see.
   - **Go free reads** (fixed after review): the capture vocabulary gained `@local.name` (local bindings) and packs a `freeReadScopes` setting. In those scopes, a bare `read` not bound locally is a package-level name and is kept, then linked as `same-package` at query time. The Go doctor oracle now also reads names inside top-level `const (`/`var (`/`type (` groups. Numbers are in `docs/baselines.md`.
   - `core/generated.ts` became `core/pathClasses.ts` (`matchesAny`, `isGeneratedPath`, `isTestPath`, `isEntryPointPath`), shared by tools and add-ons.
   - **`init`** (decided in review, as in v1 but explicit): `init` creates the data directory and writes `config.json` with every setting plus `"$schema": "./config.schema.json"`, a JSON Schema generated from the zod schema with descriptions and defaults, so editors complete and check the file. Every other command (except help and version) stops with "run init first" when the config is missing. Re-running `init` keeps the user's values, adds settings introduced since with their defaults, drops ones no longer supported and reports both. An invalid config is left untouched. Defaults a user already has in their file are not updated by a re-run, since they cannot be told apart from deliberate choices.
   - **Install** (decided in review, replacing v1's build): no build step and no `dist/`. `package.json`'s `bin` points at `index.ts` (executable, `#!/usr/bin/env -S bun --no-env-file`), so `bun link` puts the live source on PATH as `agentic-indexer`.
     - v1 generated a bash wrapper with absolute paths to the checkout and its `.env`. That broke when the repo moved, kept API keys inside a git working tree, and still let Bun auto-load the indexed project's `.env`.
     - The CLI now loads a per-user env file (`$XDG_CONFIG_HOME/agentic-indexer/.env`, default `~/.config/...`, or `IDXR_ENV_FILE`). Variables already set (shell, MCP client `env`) win, and a project's `.env` is never read.
     - A standalone binary (`bun build --compile`, with the grammar `.wasm` files embedded and no secrets inlined) is deferred until there is a release to ship.
6. **Docs**: keep `AGENTS.md` current with each phase; write `README.md` (install, MCP setup, tools, configuration).

## Verification

- `bun run lint` and `bun run test` after each phase; new tests for store, freshness, extractor, resolution, each tool, and the pack conformance suite.
- `agentic-indexer doctor --cwd ../../ECN/unHussle` targets ("today" = v1 baseline from `docs/baselines.md`):
  - 0 ghost files (today 20), 0 files missing from the index (today 86), 0 hash mismatches (today 2), 0 symbols at the wrong line (today 18), 0 re-extract diffs
  - 0 source files without symbols where the oracle finds declarations (today 114)
  - exported-declaration recall ≥ 99% (today 87.0%)
  - usage recall ≥ 97% over (symbol, file) pairs, against files that use the symbol by text: they mention the name and import its defining module by name or as a namespace (or share its Go package); remainder labelled as text mentions (v1 under the same measure: 70.7%). Plain word matches were the first baseline but count same-named symbols, keys and comments as usages, so the doctor was sharpened in Phase 4 (`docs/baselines.md`).
- Freshness: edit, add, delete and rename files with no server running, then query; switch git branches; each answer must match disk on the first call.
- Concurrency: three `serve` processes on one workspace while files change; no `database is locked`, one watcher leader.
- Agent trial: run a set of navigation tasks on unHussle through the MCP only and count fallbacks to grep/sed/cat.
