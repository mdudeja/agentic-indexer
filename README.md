# Agentic Indexer

A code index for AI coding agents, served over [MCP](https://modelcontextprotocol.io).

Agents navigate code with `grep`, `cat` and `sed`. That works, but it is slow, burns context on whole files, and misses usages that a text match cannot see. Agentic Indexer gives the agent tools that answer the questions it actually has:

- Where is this defined?
- Who uses it?
- What does this file contain?
- What breaks if I change it?

It answers from a symbol-level index built with [tree-sitter](https://tree-sitter.github.io/).

Every answer is checked against the files on disk before it is returned. You can edit, switch branches or delete files at any time, and the next answer reflects it. No re-index step, no stale results.

```text
$ agentic-indexer references src/config/userEnv.ts#loadUserEnv
Definition: function src/config/userEnv.ts#loadUserEnv (exported)  src/config/userEnv.ts:22  — async function loadUserEnv( path = userEnvPath(), env: Env = process.env, ): Promise<string[]>
3 usages in 2 files.

Imported (linked through an import that resolves to the definition): 3
  index.ts:52  call [main]  await loadUserEnv()
  tests/config/userEnv.test.ts:53  call  expect(await loadUserEnv(join(ws.root, 'user.env'), env)).toEqual(['B'])
  tests/config/userEnv.test.ts:55  call  expect(await loadUserEnv(join(ws.root, 'missing.env'), env)).toEqual([])

Imported by 2 files: index.ts, tests/config/userEnv.test.ts
```

## Features

- **Nine tools** for navigation, analysis and review: `map`, `outline`, `search`, `read`, `references`, `graph`, `analyze`, `changes`, `status`. The same tools work from the command line.
- **Resolved links, labelled by confidence.** Usages are linked through imports and re-exports to the actual definition. Matches by name alone are shown separately, and never presented as links.
- **Always current.** Files are re-checked on every query, and a background watcher keeps large workspaces fast. Several agents can share one workspace safely.
- **First-class support** for TypeScript, JavaScript (with JSX/TSX), Python, Go and Rust. Basic support for 22 more languages, and text search for every file.
- **Optional add-ons**, all off by default:
  - precise answers from language servers;
  - one-line summaries of undocumented code;
  - semantic search over embeddings.

  The add-ons work with Anthropic, OpenAI, Gemini, Voyage or a local Ollama.
- **Local.** The index is a SQLite file in your workspace. Nothing leaves your machine unless you turn on an add-on that calls a model API.

## Requirements

- [Bun](https://bun.sh) 1.4 or newer.
- Linux or macOS.
- Optional:
  - `git`: faster file listing that follows `.gitignore`, and history for `analyze` hotspots.
  - [ripgrep](https://github.com/BurntSushi/ripgrep) (`rg`): faster text search.
  - Language servers, for the LSP add-on (see [Language servers](#language-servers)).

## Install

```bash
git clone https://github.com/mdudeja/agentic-indexer.git
cd agentic-indexer
bun install
bun link
```

`bun link` puts an `agentic-indexer` command on your `PATH` (in `~/.bun/bin`) that runs this checkout directly. There is no build step.

Check that it works:

```bash
agentic-indexer --version
```

To update, run `git pull && bun install`, then run `agentic-indexer init` again in each workspace you use. `init` keeps your settings and adds any new ones.

## Quick start

From the root of the project you want to index:

```bash
agentic-indexer init     # creates .agentic/indexer/config.json
agentic-indexer index    # builds the index (seconds for most projects)
agentic-indexer map      # an overview of the codebase
```

`init` is required once per workspace. Every other command refuses to run until it has been done.

The index and config live in `.agentic/indexer/` inside the workspace. Add `.agentic/` to your `.gitignore`. To keep them out of the workspace entirely, see [Environment variables](#environment-variables).

Try a few tools:

```bash
agentic-indexer outline src/                  # declarations in every file under src/
agentic-indexer search "parseConfig"          # symbols and text matches
agentic-indexer references parseConfig        # every usage, grouped by confidence
agentic-indexer read src/config.ts#parseConfig
agentic-indexer graph parseConfig --mode impact
```

Every command takes `--cwd <dir>` to point at a workspace other than the current directory, and `--help` to list its options.

## Connect it to your agent

`agentic-indexer serve` speaks MCP over stdio. Register it with your MCP client, one server per workspace.

**Claude Code:**

```bash
claude mcp add agentic-indexer -- agentic-indexer serve --cwd /path/to/project
```

**Other clients** (Cursor, Windsurf, Claude Desktop, and so on) take a JSON entry like this:

```json
{
  "mcpServers": {
    "agentic-indexer": {
      "command": "agentic-indexer",
      "args": ["serve", "--cwd", "/path/to/project"]
    }
  }
}
```

The server tells the agent what each tool is for, so no extra prompting is needed. It also:

- runs the file watcher;
- reloads `config.json` when you edit it;
- runs enabled add-ons in the background.

### From the agent's `/` menu

The server also offers four MCP prompts. Clients list them with their slash commands; Claude Code shows them as `/mcp__agentic-indexer__<name>`. Each one runs the tools first and hands the agent their answer as is, with a short request, so a diagram or reading order appears in the conversation exactly as the tool printed it.

| Prompt | Arguments | What you get |
|---|---|---|
| `review-changes` | `since` (default `HEAD`), `format` (`order`, `mermaid`, `dot`) | The `changes` reading order, and a walk-through that points out risky or unfinished parts. |
| `map-diagram` | `path` (comma-separated), `format` (`mermaid`, `dot`), `depth` | The `map` diagram, and a description of the main parts and how they depend on each other. |
| `explore` | `path` (comma-separated) | The `map` overview, and where to start reading. |
| `before-change` | `symbol` (required) | `references` and `graph --mode impact` for the symbol, and what to check and test before changing it. |

If your client cannot find the command, use the full path, for example `/home/you/.bun/bin/agentic-indexer`. GUI apps often do not see your shell's `PATH`.

### Help your agent use it

Agents often fall back to `grep` and `cat` out of habit, even with the server connected. Three optional nudges, from most to least effective; the indexer never edits your instruction files or settings itself:

1. **An instruction snippet.** `agentic-indexer instructions` prints a short Markdown block (about 15 lines): one line per tool saying what it replaces, plus the handle format. Paste it into `CLAUDE.md`, `AGENTS.md` or `GEMINI.md`:

   ```bash
   agentic-indexer instructions >> CLAUDE.md
   ```

2. **A skill** with step-by-step recipes: orientation, before changing a symbol, tracing behaviour, clean-up, reviewing changes, and what to do when an answer looks wrong. `agentic-indexer skill` prints its path, so you can link it into your agent's skills directory:

   ```bash
   ln -s "$(agentic-indexer skill)" ~/.claude/skills/agentic-indexer
   ```

3. **A hook (Claude Code).** `agentic-indexer hint` reads a `PreToolUse` hook payload on stdin. When the agent is about to grep for an identifier, it adds a note pointing at `references` and `search`. It never blocks or approves anything, and says nothing otherwise. In `.claude/settings.json`:

   ```json
   {
     "hooks": {
       "PreToolUse": [
         {
           "matcher": "Grep|Bash",
           "hooks": [{ "type": "command", "command": "agentic-indexer hint" }]
         }
       ]
     }
   }
   ```

   Other agents with pre-tool hooks can call the same command, if they send `tool_name` and `tool_input` the same way.

`status` shows how many tool calls the indexer answered in the last 7 days, by tool, so you can see whether the nudges work.

## Tools

| Tool | What it answers |
|---|---|
| `map` | Orientation: languages, directories and their likely role, entry points, the most-used symbols. Start here in an unfamiliar codebase. `--format mermaid` or `--format dot` draws how the directories depend on each other. |
| `outline` | Every declaration in a file, directory or glob, with line ranges and signatures. `--docs` adds the first line of each doc comment, or a generated summary. |
| `search` | Text or regex over files on disk, grouped by file with the enclosing symbol of each hit. Also symbol names, file paths, and (with embeddings) `--mode semantic`, which finds code from a description of what it does. |
| `read` | Numbered source lines: a symbol (`path#Class.method`), a range (`path:10-40`), a line with context (`path:25`) or a whole file. `--precise` adds the type from the language server. |
| `references` | Every usage of a symbol, grouped by confidence: same file, imported, same package, member by name, name only. Also lists the importing files, and `--text-mentions` adds unlinked text mentions. `--precise` compares with the language server. |
| `graph` | Callers and callees to depth N, or `--mode impact`: the files and tests affected by changing a symbol or file. |
| `analyze` | Code health: `dead` code (by confidence), `coupling` between files and directories (with cycles), git `hotspots`. |
| `changes` | What changed since a git revision (default `HEAD`: your uncommitted work), which declarations changed, how the changed files use each other, and an order to read them in. `--format mermaid` draws it, `--format dot` draws it with Graphviz, and `--format json` is for editors and scripts. |
| `status` | Index health: files by language and status, files that failed to parse, the watcher, add-ons. `--doctor` verifies the index against disk. |

### Drawing the codebase

`map --format mermaid` draws how the code depends on itself: directories linked by the imports between them, each labelled with its size and likely role. Links between two directories that import each other are red: the same cycles `analyze --mode coupling` reports. Pass one or more paths to zoom in. Neighbours outside those paths are shown dashed, so you can still see what the zoomed part connects to. `--depth` sets how deep directories are split. Small scopes (30 code files or fewer) are drawn file by file; `--grain` overrides that.

```bash
agentic-indexer map --format mermaid --depth 1            # the whole repository
agentic-indexer map src/core src/tools --format mermaid   # two directories and their neighbours
agentic-indexer map --format dot --depth 2 | dot -Tsvg -o map.svg
```

Mermaid diagrams are capped at 40 nodes. When there are more than three links per node, the weakest are left out (`--min-imports` picks the threshold yourself). Either way, the answer says what was left out. For bigger views use `--format dot` and [Graphviz](https://graphviz.org), or `--format json` for your own tools.

### Reviewing changes

After an agent edits many files, `changes` tells you where to start reading. It compares the working tree with a revision (`HEAD` by default; untracked files count as added), and orders the changed files so that each comes before the files that use it. Files that use each other form one step. A changed test is listed with the file it tests, and the answer ends with the tests to run.

```
$ agentic-indexer changes
Changes since HEAD (a1b2c3d): 4 files (3 connected, 1 other, 0 removed). Start at 1; each file is followed by what uses it.
1. src/lib/math.ts  M  ~add (signature)   ← used by 2
     test: src/lib/math.test.ts  A  (no declaration changes)
2. src/app.ts  M  ~main   ← uses 1

Other (no link to another changed file):
  README.md  M  (no declaration changes)

Tests to run: src/app.test.ts, src/lib/math.test.ts
```

`+` marks an added declaration, `-` a removed one and `~` a changed one. Pass any revision to review more than the working tree: `changes main` for a branch, or a checkpoint's commit id. `--direction entry-first` starts from the files that use the others. `--format mermaid` draws the same graph with the same numbers, for a PR description:

```mermaid
flowchart LR
  n1["1 · src/lib/math.ts<br/>~add"]:::modified
  n2["src/lib/math.test.ts"]:::added
  n3["2 · src/app.ts<br/>~main"]:::modified
  n2 -.->|tests| n1
  n3 ==>|"add"| n1
  classDef added fill:#dafbe1,stroke:#1a7f37,color:#1f2328
  classDef modified fill:#ddf4ff,stroke:#0969da,color:#1f2328
```

A thick arrow means the file uses declarations that changed in the other; a thin one means it only imports it.

For a large change set, `--format dot` gives the same graph for [Graphviz](https://graphviz.org), which lays out hundreds of files cleanly. The output is plain DOT, so it pipes straight into `dot`:

```bash
agentic-indexer changes main --format dot | dot -Tsvg -o changes.svg
```

Symbols are addressed by **handles**: `path#Name`, or `path#Class.method` for a member. `search`, `outline` and `references` print them, and every tool accepts them. A bare name also works. If it matches several symbols, the tool answers for the best match and lists the others.

Answers stay short. When output is cut, the answer says how much was left out and how to get the rest. A footer appears only when something limits the answer, such as files still being indexed or a file that failed to parse.

## Languages

| Support | Languages |
|---|---|
| **First-class**: declarations, imports and exports, references resolved across files, call graphs | TypeScript, TSX, JavaScript, JSX, Python, Go, Rust |
| **Basic**: declarations and references by name | C, C++, C#, Java, Ruby, PHP, Lua, Elixir, Elm, Dart, Scala, Swift, OCaml, R, Solidity, Gleam, D, Fortran, Nix, Racket, Emacs Lisp |
| **Text only**: text and regex search | Every other text file |

Generated code (protobuf, sqlc, `*.gen.*`, `generated/` directories and so on) is indexed and linked like any other code. It is ranked after hand-written code and tagged `(generated)`.

## Configuration

`init` writes `config.json` with every setting at its default, plus `config.schema.json` next to it. Editors that understand JSON Schema (VS Code, Neovim with `jsonls`, JetBrains) then offer completion and descriptions for every field.

Run `init` again after updating Agentic Indexer. It keeps your values, adds new settings and removes ones that no longer exist. Unknown keys are rejected, so a typo fails loudly instead of being ignored.

| Setting | Default | Purpose |
|---|---|---|
| `ignore_patterns` | `node_modules/`, `.venv/`, lock files, … | Paths never indexed (gitignore syntax), on top of `.gitignore`. |
| `max_file_bytes` | 1 MiB | Larger files are skipped. |
| `test_file_patterns` | `**/*.test.*`, `tests/**`, `*_test.go`, … | Test files, for impact analysis and `map`. |
| `entry_point_patterns` | `**/index.*`, `**/main.*`, … | Entry points. `analyze` does not report their exports as dead code. |
| `generated_patterns` | `**/generated/**`, `*.pb.go`, … | Generated code, ranked last and tagged. |
| `directory_roles` | `tests`, `docs`, `UI`, `API`, `shared code`, … | The roles `map` shows for directories: each role lists the directory names that signal it (`"shared code": ["lib", "utils", …]`). The first match wins. Your list replaces the defaults as a whole, so edit the one `init` wrote. |
| `debug_logs` | `false` | Write debug logs to `logs/indexer.log` in the data directory. |
| `addons` | all off | See [Add-ons](#add-ons). |

A running `serve` or `watch` picks up changes to `config.json` without a restart.

## Environment variables

The `agentic-indexer` command reads environment variables from your shell, and from a per-user env file at `~/.config/agentic-indexer/.env`. It uses `$XDG_CONFIG_HOME/agentic-indexer/.env` if `XDG_CONFIG_HOME` is set, or any file named by `IDXR_ENV_FILE`. Variables already set in the shell, or in your MCP client's `env` block, take precedence over the file.

It never reads a `.env` file from the workspace it indexes, so a project's secrets do not leak into the indexer and the indexer's keys stay out of your projects. [`.env.template`](.env.template) is a starting point for the per-user file.

| Variable | Default | Purpose |
|---|---|---|
| `IDXR_DATA_DIR` | `<workspace>/.agentic/indexer` | Where the config, index and logs live. Set it to an absolute path to keep them out of the workspace. |
| `IDXR_AGENTIC_DIR` | `.agentic` | The workspace directory holding `indexer/`, when `IDXR_DATA_DIR` is not set. |
| `IDXR_LOG_LEVEL` | `warning` | `debug`, `info`, `warning`, `error` or `none`. Logs go to stderr. |
| `IDXR_WATCHER_HEARTBEAT_MS` | `5000` | How often the watcher reports that it is alive. Another process takes over after three missed beats. |
| `IDXR_ANTHROPIC_API_KEY`, `IDXR_OPENAI_API_KEY`, `IDXR_GEMINI_API_KEY`, `IDXR_VOYAGE_API_KEY` | — | API keys for the add-ons. |

API keys are only ever read from the environment. The config file names the variable to read (`api_key_env`) but cannot hold the key itself.

## Add-ons

Add-ons are enabled under `addons` in `config.json`. Indexing never waits for them. When one is unavailable (a server is not installed, an API is down), tools answer from the index and say why in a footer.

### Language servers

`addons.lsp.enabled: true` lets `references --precise` and `read --precise` ask a language server:

- `references --precise` shows which usages the server confirms, and any the index missed.
- `read --precise` adds the symbol's type.

A server starts on first use and stops after 10 idle minutes.

| Language | Default server | Install |
|---|---|---|
| TypeScript, JavaScript | `typescript-language-server` | `bun add -g typescript-language-server typescript` |
| Python | `pyright-langserver` | `bun add -g pyright` |
| Go | `gopls` | `go install golang.org/x/tools/gopls@latest` |
| Rust | `rust-analyzer` | `rustup component add rust-analyzer` |

The defaults never run project code or download anything. rust-analyzer runs no build scripts, proc macros or `cargo check`, and the TypeScript server fetches no typings. To use a different server, or other options, set `addons.lsp.servers`.

### Summaries

`addons.summaries.enabled: true` writes a one-line summary for each undocumented function, method, class or type. Summaries appear in `outline --docs` (marked `(summary)`), and are searched by symbol and semantic search.

Not every declaration is summarised:

- Only exported declarations, and unexported ones of at least `min_lines` lines (default 5).
- Code that already has a doc comment is skipped, and so are test and generated files.
- Summaries are stored by content, so each version of a declaration is summarised once. Re-indexing, switching branches or editing other code costs nothing.

| `provider` | Default model | Key variable |
|---|---|---|
| `anthropic` (default) | `claude-haiku-5-5` | `IDXR_ANTHROPIC_API_KEY` |
| `openai` | `gpt-4o-mini` | `IDXR_OPENAI_API_KEY` |
| `gemini` | `gemini-3-flash-preview` | `IDXR_GEMINI_API_KEY` |
| `ollama` | `qwen2.5-coder` (local) | none |

`model`, `base_url` and `api_key_env` override the preset. Any OpenAI-compatible server works through `provider: "openai"` with a `base_url`, for example OpenRouter, LM Studio or vLLM.

With `write_to_source: true`, summaries are also inserted into your source files as doc comments. This is off by default.

### Embeddings

`addons.embeddings.enabled: true` embeds each declaration (its name, signature, doc comment or summary, and path), enabling `search --mode semantic`, for queries like "where do we retry failed HTTP requests". Vectors are cached by content and model.

| `provider` | Default model | Key variable |
|---|---|---|
| `ollama` (default) | `nomic-embed-text` (local) | none |
| `openai` | `text-embedding-3-small` | `IDXR_OPENAI_API_KEY` |
| `gemini` | `gemini-embedding-001` | `IDXR_GEMINI_API_KEY` |
| `voyage` | `voyage-3.5-lite` | `IDXR_VOYAGE_API_KEY` |

### Running the jobs

While `serve` or `watch` runs, enabled jobs run in the background after files change. Only one process per workspace runs them. To run them yourself, with a progress line:

```bash
agentic-indexer enrich --dry-run    # how many model calls it would make, without making them
agentic-indexer enrich              # summaries, then embeddings
agentic-indexer enrich --summaries --limit 50   # a trial run: at most 50 calls
```

`status` shows how much is still waiting.

## Commands

| Command | Purpose |
|---|---|
| `init` | Create or update `config.json` and its schema. |
| `serve` | MCP server on stdio, with the watcher. |
| `index` | Bring the index up to date. Optional: every tool does this for what it reads. |
| `watch` | Run the watcher in the foreground. |
| `doctor` | Check the index against the working tree. Exits 1 if a check fails. |
| `enrich` | Run the add-on jobs once. |
| `instructions` | Print the snippet for your agent's instruction file. Needs no workspace. |
| `skill` | Print the path of the bundled agent skill. |
| `hint` | Pre-tool hook that adds a note when an agent greps for an identifier. Never blocks. |
| `<tool>` | Any tool from the table above, e.g. `agentic-indexer outline src/`. |

## How it stays correct

- **Per-file facts.** The index stores only what each file says about itself: its declarations, references and imports. Which definition a reference points to is worked out when you ask. So re-indexing one file can never leave another file's results wrong.
- **Checked on every query.** Before answering, a tool compares the files it needs with the disk and re-indexes any that changed. While a watcher runs, this costs almost nothing. Without one, the tool re-checks the whole workspace, which takes milliseconds for most projects.
- **One watcher per workspace.** Several `serve` processes (several agents, or several editor windows) share one index. One of them watches for changes, and another takes over if it exits.
- **Visible gaps.** A file that fails to parse, or a language without full support, is reported in `status` and in the footer of affected answers, never hidden.
- **`doctor`.** Checks the index against regex-based scans of the source that do not use the index. It reports missing files, stale rows, symbols at the wrong line, and how many real usages `references` finds.

## Troubleshooting

- **An answer looks incomplete:** run `agentic-indexer status`, then `agentic-indexer doctor`.
- **The MCP server does not start:** run the command from your client config in a terminal. It prints the error (for example a missing `init`).
- **More detail:** set `IDXR_LOG_LEVEL=debug`, or `debug_logs: true` in `config.json`.

## Contributing

See [AGENTS.md](AGENTS.md) for the architecture, design rules and conventions (written for people and AI agents alike). Before sending a change, run:

```bash
bun run lint
bun run test
```

## License

MIT. See [LICENSE](LICENSE).
