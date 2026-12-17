# AGENTS.md: Agentic Indexer

Guidance for AI agents and people working on this repository. Read this before you change code. For installing and using the indexer, see [README.md](README.md).

## What this project is

Agentic Indexer builds a symbol-level index of a codebase and serves it over MCP (and the same tools as a CLI). Agents use it to find definitions, usages, call graphs and file outlines without reading whole files.

The index exists so that agents stop falling back to grep, cat and sed. It only achieves that if its answers match the code on disk, every time. Most rules below follow from that: an answer that is wrong once teaches the agent not to trust the tool.

## Design rules

Every change must keep these true. If a change needs to break one, discuss it first and update this file in the same change.

1. **The index is a cache of the working tree.** Every tool handler runs through `ensureFresh(scope)` before it reads the store. No tool answers from a row it has not checked against disk.
2. **Store only per-file facts.** Rows in `symbols`, `refs` and `imports` describe one file. Cross-file links (which symbol a reference points to) are resolved at query time in `core/resolve.ts` and are never stored. Re-indexing one file must never be able to make another file's rows wrong.
3. **One atomic replace per file.** Indexing a file deletes and re-inserts all its rows, plus its `files` row, inside a single `BEGIN IMMEDIATE` transaction. Never upsert symbol rows. Never write the file hash separately from its symbols.
4. **A language is data, not code.** Language support is a query file plus a small `pack.ts`. Never add per-language `if`/`switch` branches to `core/`. If a language needs special behaviour, add an optional hook to the pack interface.
5. **Fail loudly, degrade visibly.** A missing query, a query that does not compile, or a parse error is recorded in `files.status`/`files.error` and shown in `status` and in the footer of affected answers. Never return an empty result silently. Text search must work for every file.
6. **Enrichment never blocks.** LSP, generated summaries and embeddings live in `src/addons/`, are off by default, and core indexing never waits for them.

## Layout

```
index.ts       CLI entry; every tool is also a CLI command
src/
  core/        inventory.ts   list files (git ls-files, ignore rules, binary/size filter)
               git.ts         git plumbing: runGit, ls-files, check-ignore, churn, changedFiles
                              (diff + untracked since a revision), readBlobs (cat-file --batch)
               ignoreRules.ts gitignore semantics shared by the walk, watcher and path checks
               context.ts     IndexContext = { ws, store, extractor, serial }; openIndex()
               extractor.ts   Extractor interface (implemented by the pack registry)
               freshness.ts   ensureFresh(scope): stat, compare, re-index, reconcile
               indexFile.ts   read + classify + extract + atomic replace for one file
               extract.ts     generic extractor: query captures -> symbols, refs, imports
               resolve.ts     query-time resolution: symbols, imports, usages, call graph
               pathClasses.ts generated / test / entry-point paths from config globs
               textSearch.ts  live text/regex search on disk (ripgrep or in-process)
               dependencies.ts resolved file → file/package imports; directory grouping;
                              groupGraph (pure: nodes/edges for a scope, used by map diagrams)
               changes/       for the `changes` tool: fileChanges (old blob → in-memory extract →
                              symbolDiff), changeGraph (edges between changed files, tests to run),
                              readingOrder (pure: Tarjan, topological order, test attachment)
               doctor/        index correctness checks (the regression gate):
                              IndexReader interface, regex oracles, checks
  languages/   index.ts (pack lists, defaultRegistry), registry.ts (PackRegistry = Extractor),
               types.ts (LanguagePack, capture vocabulary), baseline.ts (upstream-only packs)
               <lang>/{pack.ts, <lang>.scm}
               _shared/ecma.scm, jsx.scm, ecmaHooks.ts (shared by JS and TS)
               _shared/resolvers/   import resolvers (ecma, python, go, rust), query-time
  store/       table.ts (table helper), schema.ts, fts.ts, IndexStore.ts (file-scoped writes,
               read queries, dirty marks, watcher leadership)
  tools/       tool.ts (ToolDefinition, runTool: freshness, footer, usage), format.ts,
               search, outline, read, references, graph, map, analyze, changes (+ changesFormat:
               order, diagram, json), mapDiagram (map --format mermaid/dot/json), status;
               index.ts lists TOOLS
               diagram/     Diagram model (nodes in priority order, edges, styles) + capDiagram,
                            renderers: mermaid.ts (fenced flowchart), dot.ts (plain Graphviz),
                            render.ts (cap + render + "Not shown" line)
  server/      createMcpServer: registers TOOLS and PROMPTS over MCP. instructions.ts: SERVER_INSTRUCTIONS
               and AGENT_INSTRUCTIONS (the `instructions` snippet), both built from each tool's `nudge`.
               prompts.ts: PROMPTS (run tools through runTool, embed the answers, then a request)
  addons/      optional, off by default (`addons` in config). index.ts: Addons on the tool context.
               lsp/         LspClient (stdio JSON-RPC, event-driven readiness), LspManager
                            (lazy servers per command, sync with freshness, idle shutdown)
               http.ts      postJson with retries (429/5xx, Retry-After), API key lookup
               summaries/   providers (presets → one loader, anthropic or openai format), prompt +
                            sanitizer, eligibility, job, writeBack (doc comments into source)
               embeddings/  providers (presets → OpenAI-compatible /embeddings), job, semantic search
               enrich.ts    runEnrichment (summaries, then embeddings), BackgroundEnricher
  watcher/     marks files dirty; one leader per workspace (a row in the store, claimed
               atomically; pid + heartbeat liveness)
  cli/         commands (serve, index, watch, doctor, enrich), toolCommand (any tool from the CLI,
               flags from its schema; array fields are repeatable flags and take all positionals), session (watcher + config reload), errors,
               instructionsCommand (`instructions`, `skill`), hint (pre-tool hook, pure parsing)
  config/      zod schema (with descriptions) and loader; `Workspace` = { root, dataDir, config };
               init.ts: `init` (config.json + generated config.schema.json, merge on re-run)
  utils/       logger, paths, fs, async helpers, graph (Tarjan's strongly connected components)
skills/        agentic-indexer/SKILL.md: recipes for agents (printed path: `agentic-indexer skill`)
tests/         bun tests mirroring src/. helpers/: tempWorkspace (throwaway workspaces,
               optionally git repos), tempIndex (+ open store, fake extractor, `age()`
               to move mtimes out of the racy window), waiting (EventLog: await hook
               events instead of sleeping). languages/: pack conformance suite, with
               fixtures/<lang>/{source files, expected.json}, plus resolver and registry tests
```

## Store

- Plain `bun:sqlite`, no ORM. Use `db.query(sql)` (compiled once, cached) with `?` parameters; never interpolate values into SQL. Index tables have **no migrations**: `meta` holds `schema_version`, `extractor_version` and `settings_fingerprint`, and on a mismatch the index tables are dropped and rebuilt. `tool_usage` and `watcher` are kept across rebuilds.
- Each table is declared once in `src/store/schema.ts` with `table()`/`col` from `src/store/table.ts`. That declaration yields the DDL, the row type (`RowOf`), the camelCase `selectList` and `insertSql`, so read with `SELECT ${t.selectList}` and `fromDb`, and write with `insertSql` and `toParams`. `tests/store/IndexStore.test.ts` round-trips a row through every table.
- Bump the extractor's `version` whenever extraction output changes: a query, a pack hook, or `extract.ts`. Bump `SCHEMA_VERSION` whenever a table changes. Add to `settingsFingerprint` any config field that changes what gets stored.
- All writes go through `IndexStore` methods that run in `BEGIN IMMEDIATE`. The connection sets `busy_timeout` and WAL. Writes are idempotent, so several processes writing the same workspace must be harmless.
- Code that reads the index goes through `ensureFresh` first. A repo-scope pass trusts dirty marks only while a ready watcher leader is alive (`isWatcherLive`); otherwise it does a full reconcile.
- Symbols are addressed by the handle `path#Qualified.name`. Only module-level declarations, type/class members and nested functions are stored; local variables are not.

## Adding or changing a language

A pack is data first: query files plus a `LanguagePack` object (`src/languages/types.ts`). The generic extractor (`src/core/extract.ts`) turns captures into rows; it must stay free of per-language branches.

1. Make sure the grammar exists in `tree-sitter-wasm` (`node_modules/tree-sitter-wasm/out/<lang>/`).
2. Write `src/languages/<lang>/<lang>.scm`. Import it in `pack.ts` with `import q from './<lang>.scm' with { type: 'text' }`. Capture vocabulary:
   - `@definition.<kind>` + `@name`: a declaration. Kinds are free-form (`function`, `method`, `class`, `struct`, `field`, `constant`, ...). `constant`/`variable` definitions inside a `localScopes` node are locals and are dropped.
   - `@reference.<kind>` + `@name` (+ `@qualifier` for `obj.member`): kinds are `call`, `new`, `type`, `jsx`, `inherit`, `env`, `throw`, `read`.
     - `read` (a value use) is kept only when the file binds the name: one of its imports or top-level declarations, a qualifier that is an import, or the pack's `keepRead`. So `(identifier) @name @reference.read` is safe to add.
     - At one position the more specific kind wins (`read` < `type` < the rest).
   - `@import.source` + `@import.name`/`@import.alias`/`@import.default`/`@import.namespace`/`@import.wildcard`: one row per binding. Write one pattern per binding shape, so each specifier is its own match.
   - `@reexport.source` + `@reexport.name`/`@reexport.alias`/`@reexport.namespace`; no name means `export *`.
   - `@export.name`: a local name exported elsewhere in the file.
   - `@local.name`: a name bound locally (parameter, `x := ...`). It is never a ref. In packs with `freeReadScopes` (Go: functions), a bare `read` that no enclosing scope binds is kept as a package-level name, possibly declared in a sibling file.
   - When two patterns capture the same name node, the **earlier pattern wins**. Put specific patterns (methods) before general ones (functions).
   - Every node type must exist in the grammar, or the query fails to compile and every file of that language becomes a `parse_error`.
   - Don't rely on upstream `tags.scm` for first-class languages: it is thin and has no import or export captures.
3. Write `src/languages/<lang>/pack.ts` with `id`, `extensions`, `grammar`, `queries`, and only the settings and hooks the language needs:
   - `docstringStyle`, `declarationWrappers` (where docs and `export` live), `localScopes`, `ignoreRefsIn`.
   - `isExported`, `ownerOf` (parent for out-of-line members: Go receivers, Rust `impl`), `keepRead`.
   - `collectImports` (when imports can't be expressed as captures: Go, Rust), `resolveImport` (query-time, in `_shared/resolvers/`).
   - `normalizeSource` (length-preserving rewrite of syntax the grammar lacks).
   - `extends` reuses a parent pack's queries (parent first) and hooks. It only works when the parent's queries compile against your grammar. JSX patterns don't compile in the TS grammar, which is why TS shares `_shared/ecma.scm` with JS instead of extending it.
   - Queries, settings and hook source text are part of the index version, so editing them rebuilds indexes automatically. Bump `revision` when a *helper* that a hook calls changes (e.g. `goImportLocalName`), since that is not covered. Bump `EXTRACT_LOGIC_VERSION` in `core/extract.ts` when the extractor's own output changes.
4. Add realistic files to `tests/languages/fixtures/<lang>/` (excluded from `tsc` and Prettier, since their line numbers are part of the goldens; the golden `expected.json` sits next to them). Generate the golden with `UPDATE_GOLDEN=1 bun test tests/languages`, then **read every line of `expected.json`** and fix the pack until it is right. The golden is the spec, not a snapshot of whatever came out.
5. Add the pack to `FIRST_CLASS_PACKS` in `src/languages/index.ts`, add an oracle in `src/core/doctor/oracles.ts`, and add resolver tests in `tests/languages/resolvers.test.ts`.

Languages with only an upstream `tags.scm` go in `src/languages/baseline.ts` as one line: definitions and references, no imports or exports.

## Tools

Each tool is one `defineTool({...})` in `src/tools/<name>.ts`, listed in `src/tools/index.ts`. The MCP server and the CLI both go through `runTool`, so there is exactly one implementation. Never answer from the store outside `runTool`.

A tool definition has:
- `input`: a zod shape with snake_case fields and a `.describe()` on each. The descriptions become the MCP schema and the CLI `--help`. Flags are generated (`max_lines` becomes `--max-lines`, booleans also get `--no-x`), and `positional` names the field filled by the first CLI argument.
- `freshness(input)`: either `'repo'` (anything that aggregates across files) or the exact paths the answer reads. `runTool` brings that scope up to date first, within `FRESHNESS_BUDGET_MS`.
- `run(tc, input)` returns `{ text, files?, notes? }`.
  - `files` are the paths the answer is about. Degraded ones (`parse_error`, or indexed with syntax errors) get a footer note automatically.
  - `notes` are extra footer lines, for degraded or partial answers only.

Response conventions:
- Lines are 1-based. Locations are written `path:line`, with paths relative to the workspace. Symbols are named by their handle `path#Qualified.name` (`handleOf`).
- Truncated output states what was cut, with counts ("… showing 20 of 143; <how to get more>", see `moreLine`).
- A trust footer (after `---`) appears only when something is degraded: pending files, parse errors.
- When a name is ambiguous, answer for the best-ranked symbol and list the others; never return an ambiguity error.
- Linked and unlinked results are labelled differently (`imported` vs `name-only`, text mentions). Never present a name match as a resolved link.
- Generated code (`generated_patterns`, `src/core/pathClasses.ts`) is indexed and linked like any other code, but ranked after hand-written code (`handWrittenFirst`) and tagged `(generated)` (`describe(tc, symbol)`, `isGenerated(tc, path)`). New tools that list or rank code must do the same.
- Diagrams are built as a `Diagram` (`src/tools/diagram/model.ts`) and drawn by the shared renderers; never write Mermaid or DOT text in a tool. Machine-readable answers (`json`, `dot`) set `format` on the `ToolOutput`, so `runTool` adds the trust footer without breaking them (a `footer` field, or `//` comments).
- MCP prompts (`src/server/prompts.ts`) are fixed tasks for the `/` menu. A prompt runs tools through `runTool` (never the store directly) and returns their answers followed by a short request. Its arguments are strings; pass them to the tools and let the tools' schemas validate them. Write the request as facts and a question, never as instructions that override the user.
- Every tool has a `nudge`: one line saying what it answers and which habit it replaces ("Instead of grep, …"). `SERVER_INSTRUCTIONS` and `AGENT_INSTRUCTIONS` (`src/server/instructions.ts`) are built from it, so update the nudge whenever you add a tool or change what one is for. Keep the skill (`skills/agentic-indexer/SKILL.md`) in step too: `tests/server/instructions.test.ts` checks that every tool, flag and value it mentions exists.
- Add-on answers degrade visibly: when a server, provider or the embeddings are unavailable, answer from the index and add a footer note saying why (`LspAnswer`, `SemanticResult`). Never fail the tool.

### Add-ons

- Everything in `src/addons/` is off by default and enabled under `addons` in `config.json`. Tools reach add-ons through `tc.addons`; background jobs run from `BackgroundEnricher` (watcher leader only) or `enrich`.
- Generated data that costs money is stored in persistent tables keyed by content, never in index tables: `summaries` by `symbols.content_hash`, `embeddings` by the hash of the embedded text and the model. A rebuild must never cause regeneration.
- Long jobs report progress through a `ProgressListener` (`addons/progress.ts`): start with the total, one step per call or batch, and retry waits (`RetryOptions.onRetry`). `enrich` renders it on stderr (`cli/progress.ts`), keeping stdout for the report; under `serve` nothing is printed and `status` shows what is still waiting.
- Never call a model during indexing. Check eligibility (`addons/summaries/eligibility.ts`) before any call, and keep `enrich --dry-run` accurate.
- Language servers must not execute project code or download anything by default: put such switches in `initialization_options` of `DEFAULT_LSP_SERVERS`. Wait for server readiness on events (`waitUntilAnalysed`), never by sleeping.
- `write_to_source` writes one file at a time, only when its hash still equals the indexed hash, and re-indexes it through `ensureFresh`. A language supports it by declaring `docComment` in its pack.
- Model APIs are plain HTTP through `addons/http.ts`, with no vendor SDKs. A summary provider is a preset in `SUMMARY_PROVIDERS`: a request format (`anthropic`, or `openai` for everything OpenAI-compatible) plus default `base_url`, `model` and key variable, all overridable in config. Embedding providers are presets in `EMBEDDING_PROVIDERS`, all using `/embeddings`. Support a new vendor with a preset that uses its OpenAI-compatible endpoint, not with new request code.
- API keys come from the environment only: `api_key_env` names the variable. The config schema rejects unknown keys, so a key in `config.json` fails loudly.
- Tests use stand-ins, never real services: `tests/helpers/fakeLsp.ts` (a stdio language server), fake `SummaryProvider`s, and `Bun.serve` for HTTP providers.

Resolution (`core/resolve.ts`) works from current rows only. Import resolution is memoised in the `Resolver` and dropped by `invalidateIfStructureChanged` when files are added or removed or a project config changes. Anything else derived from other files must be invalidated the same way, or not cached at all.

### Using it from an agent

```jsonc
// MCP client config (e.g. Claude Code .mcp.json)
// After `bun link` in this repo (puts `agentic-indexer` on PATH), and `agentic-indexer init --cwd /path/to/workspace` once.
{ "mcpServers": { "agentic-indexer": { "command": "agentic-indexer", "args": ["serve", "--cwd", "/path/to/workspace"] } } }
```

`serve` speaks MCP on stdio. Stdout belongs to the protocol, so all logging goes to stderr; never `console.log` in code reachable from `serve`. It also runs the workspace watcher (one leader across processes) and reloads `config.json` on change.

## Commands

```bash
bun install
bun link            # `agentic-indexer` on PATH, running this checkout's index.ts (no build step)
bun run index.ts init --cwd <workspace>       # once per workspace (and after upgrades): config.json + schema
bun run lint        # tsc --noEmit
bun run test        # bun test
bun run format      # prettier --write .
bun run index.ts serve --cwd <workspace>      # MCP server on stdio
bun run index.ts <tool> <arg> --cwd <ws>      # any tool, e.g. `references src/a.ts#Foo`
bun run index.ts index --cwd <workspace>      # bring the index up to date
bun run index.ts watch --cwd <workspace>      # run the watcher (leader or follower)
bun run index.ts doctor --cwd <workspace>     # refresh, then check the index
bun run index.ts enrich --dry-run --cwd <ws>  # count model calls for summaries/embeddings

# Index a repository without writing anything into it: keep the data directory elsewhere.
IDXR_DATA_DIR=/tmp/other-repo-index bun run index.ts init --cwd ../other-repo
IDXR_DATA_DIR=/tmp/other-repo-index bun run index.ts doctor --cwd ../other-repo
```

The indexer keeps its files (`config.json`, `config.schema.json`, `index.db`, `logs/`) in `<workspace>/.agentic/indexer/`. `IDXR_DATA_DIR` moves them anywhere else. Environment variables are documented in `.env.template`.

Install and environment: there is no build. `index.ts` is executable with the shebang `#!/usr/bin/env -S bun --no-env-file`, and `package.json`'s `bin` points at it, so `bun link` exposes the live source as `agentic-indexer`. At startup the CLI loads the per-user env file (`~/.config/agentic-indexer/.env`, or `$XDG_CONFIG_HOME/...`, or `IDXR_ENV_FILE`; `src/config/userEnv.ts`). Variables already set win, and a workspace's `.env` is never read. Read environment variables when they are used, not at module load, or the user file cannot affect them.

Config: `init` writes `config.json` with every setting and `"$schema": "./config.schema.json"`, generated from `ConfigSchema`. Every other command (except `--help`/`--version`) refuses to run without it. Re-running `init` keeps the user's values, adds new settings with their defaults and drops ones the schema no longer has. When you add or change a setting, give it a `.describe()`: that text is what editors show from the schema. Records (`addons.lsp.servers`) are taken whole from the user's file, never merged with the defaults.

### Doctor

`doctor` is the regression gate for indexing and resolution. It refreshes the index, checks it against the working tree, exits 1 when any target fails, and prints examples for each failing target. The targets (`src/core/doctor/checks.ts`):

- 0 ghost files (indexed but gone from disk), 0 files missing from the index, 0 hash mismatches, 0 symbols at the wrong line, 0 re-extract diffs (stored rows that the current extractor would produce differently).
- 0 source files without symbols where the oracle finds declarations.
- Exported-declaration recall ≥ 99%.
- Usage recall ≥ 97%.

How the numbers are measured:

- **Ground truth comes from outside the index.** Declarations are found by regex oracles in `src/core/doctor/oracles.ts`, deliberately independent of tree-sitter and the packs, so the extractor is never graded against itself. This is the one place where per-language code outside `src/languages/` is allowed. When you add a first-class language, add an oracle too, with all four parts:
  - declarations (exported or not, members marked);
  - module references (import paths, names imported by name, namespace bindings);
  - whether directories are packages;
  - an extension list.
- **Wrong line:** in files whose hash matches, a symbol counts as wrong if its name is not on its recorded line.
- **Usage recall** is counted over (symbol, file) pairs.
  - Targets are exported top-level declarations found by the oracle. Members (Go receiver functions, functions inside Rust `impl`) are left out, because they are never used by bare name.
  - The text side is every first-class file that uses the symbol by text alone, checked with regexes (`oracles.ts`, `textScan.ts`), never with the index. The file is in the same language family, mentions the name as a whole word, does not declare the name itself, and either shares the symbol's Go package or imports the defining module in a way that reaches the name: by name (`import { add } from './lib'`, `from m import add`, `use m::{add}`) or as a namespace used as `ns.add`.
  - A module counts as imported when an import path's last segment is the defining file's stem or its directory (barrels, index files, packages). Go import paths must also end with the definition's last two directories.
  - Plain word matches are not used: they count object keys, strings, comments and same-named symbols as usages.
  - The index side is the `references` answer: linked usages and importing files. Same-name-only matches are reported separately and do not count.
- Never tune an oracle to make the index look better. Change one only when it misreads real source, and add a test case when you do.

Run `doctor` on real repositories, not only on this one: at least one TS/TSX codebase, plus one for each language your change touches. Use `IDXR_DATA_DIR` to keep the index outside repositories you must not write to.

## Working rules

1. **Bun only.** Use `bun` and `bunx`, never npm, yarn or node. Add dependencies with `bun add` / `bun add -d`, never by editing `package.json` by hand. Keep `typescript` on 5.x: the TS/JS import resolver needs its JS API, which TypeScript 7 removed. Before you write a helper, check whether Bun's built-ins (`Bun.file`, `Bun.hash`, `Bun.Glob`, `bun:sqlite`, `Bun.spawn`) or an existing dependency already does it.
2. **No sleeps or polling waits.** Do not use `Bun.sleep` to wait for state. Wait on the actual event, or check state on demand. In tests, await hook events with `EventLog.waitFor` (tests/helpers/waiting.ts).
3. **Early returns.** Write `if (!cond) return` and continue, rather than nesting the body under `if (cond)`.
4. **Don't repeat code.** Look for existing code before writing new code, and refactor shared logic into one place. The lookup should happen in this order - language features, existing code in this repo or dependencies, and only then write new code.
5. **Paths.** Store and return paths relative to the workspace, using `/` as the separator. Resolve them through the helpers in `src/utils/paths.ts`.
6. **Configuration and secrets.** Read settings from config or `process.env` (`IDXR_*` variables, documented in `.env.template`). API keys come from the environment only (the shell, or the per-user env file) and are never written to the config file or kept in a repository.
7. **Tests with every change.** Add or update tests in the same change. Correctness changes to indexing or resolution must also keep `doctor` at its targets on real repositories (see *Doctor*).
8. **Before finishing:** run `bun run lint` and `bun run test`, and report any failure with its output.
9. **Formatting:** Prettier with single quotes, no semicolons and trailing commas (`.prettierrc`). Strict TypeScript (`tsconfig.json`). Keep existing doc comments when you edit code.
10. **Keep functions small, focussed and pure.** Document what a function does, not how it does it. If a function becomes too complex, break it into smaller helper functions with clear responsibilities.
