# Baselines

Doctor results that later phases are measured against. Re-run with:

```bash
bun run index.ts doctor --cwd ../../ECN/unHussle --v1-db ../../ECN/unHussle/.agentic/index/symbols.db
```

## v1 on unHussle (2026-12-14)

- Workspace: `../../ECN/unHussle` at commit `19b64df` (2026-11-17), clean working tree.
- Index: v1's `.agentic/index/symbols.db`, last written 2026-11-17. The 2 hash mismatches are files changed by that commit after the index was written.
- Inventory (v2 rules: `git ls-files -co --exclude-standard` plus default ignores): 554 files (490 text, 63 binary, 1 too large). 432 of them are first-class source files.

| Target | v1 | Required |
|---|---|---|
| Ghost files | 20 (14 binary fonts/images, 6 deleted) | 0 |
| Workspace files missing from index | 86 (3 first-class: all of `src-tauri/*.rs`) | 0 |
| Hash mismatches | 2 | 0 |
| Symbols at wrong line in fresh files | 18 | 0 |
| Re-extract diffs | n/a (v1 cannot be re-extracted from v2) | 0 |
| Source files without symbols (oracle finds declarations) | 114 | 0 |
| Exported-declaration recall | 87.0% (913/1050) | ≥ 99% |
| Usage recall vs word-boundary search | 54.1% (1991/3683) | ≥ 97% |

Context from the notes:
- 126 of 429 indexed source files have no symbols, and only 12 of those look genuinely empty. This is mostly the `.tsx` layer.
- Of 1050 exported symbols, 911 are mentioned in other files. For 210 of those, v1 reports no usage at all.
- In 102 cases v1 reports a usage in a file that never mentions the name. These come from v1's name matching across unrelated symbols.

## v2 after Phase 2 (2026-12-14, text-only extractor)

`IDXR_DATA_DIR=<scratch> bun run index.ts doctor --cwd ../../ECN/unHussle`. The run used the same commit and inventory as above. A full index took 72 ms, and a no-op re-check about 10 ms.

| Target | v1 | v2 (Phase 2) | Required |
|---|---|---|---|
| Ghost files | 20 | 0 | 0 |
| Workspace files missing from index | 86 | 0 | 0 |
| Hash mismatches | 2 | 0 | 0 |
| Symbols at wrong line in fresh files | 18 | 0 | 0 |
| Re-extract diffs | n/a | 0 | 0 |
| Source files without symbols | 114 | 395 | 0 |
| Exported-declaration recall | 87.0% | 0.0% | ≥ 99% |
| Usage recall | 54.1% | 0.0% | ≥ 97% |

The last three targets need extraction, which Phase 3 adds. Every file is `text_only` (490) or `skipped` (64 binary or oversized).

## v2 after Phase 3 (2026-12-14, language packs)

Same command and inventory as above. A full index (with parsing) takes about 1.25 s and a no-op re-check 7 ms. Of the 554 files, 432 are `indexed` (313 typescript, 115 tsx, 3 rust, 1 javascript), 58 are `text_only` and 64 are `skipped`. The index holds 3,235 symbols, 27,580 refs and 4,345 import bindings.

| Target | v1 | v2 (Phase 3) | Required |
|---|---|---|---|
| Ghost files | 20 | 0 | 0 |
| Workspace files missing from index | 86 | 0 | 0 |
| Hash mismatches | 2 | 0 | 0 |
| Symbols at wrong line in fresh files | 18 | 0 | 0 |
| Re-extract diffs | n/a | 0 | 0 |
| Source files without symbols | 114 | 0 | 0 |
| Exported-declaration recall | 87.0% | 100.0% (1050/1050) | ≥ 99% |
| Usage recall | 54.1% | 76.5% (2816/3683) | ≥ 97% |

**Usage recall.** The doctor's index side is still raw name matching over `refs` and `imports`, since query-time resolution arrives in Phase 4. A classification of the 867 missed (symbol, file) pairs:
- Almost all are word-boundary mentions that are not usages: object keys with a symbol's name (`projects: [...]`), string literals and JSX text, comments, and path segments in import strings (`'@/lib/entityRoutes'`).
- All 3 symbols reported with zero usages are mentioned only inside strings.
- The index reports no usage that lacks a text mention (0 unbacked pairs).

The plan's target counts these remaining mentions as labelled text matches in the `references` tool (Phase 4). The doctor will be switched to measure that tool's output then.

**Syntax warnings.** 3 files parse with recoverable errors, and their facts are still extracted:
- `export type * from` (TS 5.0) in `common/types/index.ts`. Since fixed by the TS pack's `normalizeSource`.
- `import('…').T` type queries in two other contexts the bundled grammar mis-parses: in a call's type argument followed by a template literal (`common/testing/baseline.ts`), and inside an object type in a generic argument (`src/lib/entityActions/registry.ts`). Both stay visible as `1 syntax error` warnings, and the rest of each file is extracted.

**Cross-check.** On v1's own repository (171 files) and on this repository (102 files), every target except usage recall passes too (100% export recall, 0 files without symbols).

## v2 on volunteer_management (2026-12-14, Go + TS)

`/home/md/Projects/VIBES/volunteer_management/repo` (read-only). It has a Go service (`services/programme`, 182 files, one `go.mod`), a TS/TSX admin app (`apps/admin-web`) and a Flutter app (`apps/mobile`), which is out of scope.

- **Setup:** the index and config live in `IDXR_DATA_DIR`. The config is the defaults plus `apps/mobile/` in `ignore_patterns`.
- **Size and speed:** 395 files (249 indexed: 182 go, 35 typescript, 30 tsx, 2 javascript; 146 text_only). The index holds 15,534 symbols, 68,633 refs and 1,946 imports. A full index takes about 1.6 s.

| Target | v2 | Required |
|---|---|---|
| Ghost / missing / hash / wrong-line / re-extract | all 0 | 0 |
| Source files without symbols | 0 | 0 |
| Exported-declaration recall | 100.0% (5092/5092) | ≥ 99% |
| Usage recall | 84.9% (11703/13789) | ≥ 97% |

- **Go fix found by this repo.** Method values and fields reached through non-import qualifiers (`sources.Attendance.ChangedMine`, `cfg.Limits.MaxConns`) were dropped as `read` refs. Go's `keepRead` (capitalised names) now also applies to qualified reads, and the read pattern accepts any operand. Usage recall went from 77.0% to 84.9%.
- **Remaining zero-usage symbols** are generated API models (`api.gen.go`) whose only other mention is a key in the generated TS schema, plus TS names that only collide with local variables or object keys.
- **One syntax warning:** `plans_test.go` uses Go 1.26+ `new(expr)`, which the bundled Go grammar predates. Only that expression is affected.

## v2 after Phase 4 (2026-12-14, query-time resolution, module-aware doctor)

The doctor's v2 index side is the `references` answer: usages linked through imports, same file or same package, plus importing files. Same-name references the index could not link are reported in a note and not counted.

The text side was sharpened during Phase 4 (see *How the numbers are measured*). A file counts as a text user only if it reaches the symbol through its defining module or package. Plain word matches counted every same-named symbol, object key and comment, so on Go they made 30% of correct answers look like misses.

| Repo | v1 | v2 | Required |
|---|---|---|---|
| unHussle (TS) | 70.7% (1702/2406) | 99.9% (2404/2406) | ≥ 97% |
| volunteer_management (Go + TS) | — | 98.7% (2287/2318) | ≥ 97% |
| agentic_indexer_v2 (this repo) | — | 100.0% (520/520) | ≥ 97% |
| agentic_indexer_mcp (v1's repo) | — | 100.0% (580/580) | ≥ 97% |

**Every doctor target now passes on all four repositories.**

The remaining Go misses are:
- mentions inside comments that look like a qualified use (`// … *access.Service`);
- struct fields that share a type's name.

Fixes found while reaching these numbers, each a real resolver bug:
- default imports linked to the wrong symbol;
- namespace imports listed as importers of every symbol in a module;
- bare-name calls linked to same-named properties of other types.

**Tool latency** (in-process, after a no-op reconcile of 4–6 ms):
- unHussle: map 30 ms, references 45 ms, search 13 ms, outline 8 ms, graph 9 ms.
- volunteer_management: map 104 ms, references 15 ms.

## Go free reads and grouped declarations (2026-12-14, after Phase 5)

`analyze` found the gap. In Go, a lowercase package-level value used in a sibling file of the same package (`a.record(ctx, ended > 0, actionRoleEnded, id)`) was not a ref. Bare reads were kept only for capitalised names or names declared in the same file, because the extractor could not tell such a name from a local variable.

- **Fix:** the Go query marks local bindings (`@local.name`: parameters, `:=`, range, type-switch and receive variables, local `var`/`const`). The pack names its function scopes (`freeReadScopes`). A bare read that no enclosing function binds is now kept, and query-time resolution links it as `same-package`. Go reads on volunteer_management went from 22,420 to 22,627 (+0.9%), so locals stay out.
- **Doctor:** the Go oracle did not see names inside top-level `const (`/`var (`/`type (` groups. It now reads them, which adds 1,324 exported declarations to the measure on volunteer_management.
- Unexported Go names are still not measured. As words they collide with locals, comments and strings in sibling files (`day := …`, "record attendance"). Measuring them was tried and gave 95.0%, with the misses almost all text-side false positives. The golden fixture covers the fix instead.

| Repo | Exported-declaration recall | Usage recall |
|---|---|---|
| volunteer_management | 100.0% (6416/6416) | 98.9% (2897/2930), was 98.7% (2287/2318) |
| unHussle, this repo, v1's repo | unchanged (100%) | unchanged (99.9%, 100%, 100%) |

## How the numbers are measured

- **Ground truth comes from outside the index.** Declarations are found by the regex oracles in `src/core/doctor/oracles.ts`, not by tree-sitter, so the extractor is never graded against itself.
- **Wrong line:** in files whose hash matches, a symbol counts as wrong if its name is not on its recorded line. v1 records some multi-declarator `let` statements at the declaration line rather than the name line, and those count too.
- **Usage recall** is counted over (symbol, file) pairs.
  - **Targets** are exported top-level declarations found by the oracle. Members (Go receiver functions, functions inside Rust `impl`) are left out, because they are never used by bare name.
  - **The text side** is the set of first-class files that use the symbol by text alone. All of these must hold, checked with regexes over the source (`src/core/doctor/oracles.ts`, `textScan.ts`), never with the index:
    - the file is in the same language family;
    - it mentions the name as a whole word;
    - it does not declare the name itself (in Go, its package does not);
    - it either shares the symbol's package (Go only, with an unqualified mention), or imports the defining module in a way that reaches the name. That means by name (`import { add } from './lib'`, `from m import add`, `use m::{add}`), or as a namespace used as `ns.add` (always the case for Go packages).
  - **Module matching:** a module counts as imported when an import path's last segment is the defining file's stem or its directory (barrels, index files, packages). Go import paths must also end with the definition's last two directories.
  - **Why not plain word matches:** earlier phases counted every file that mentioned the name, which counted object keys, strings, comments and same-named symbols as usages. In Go, for example, every package's own `New` counted against `generated.New`. The numbers in the Phase 1–3 sections use that older, looser text side.
  - **For v2** the index side is the `references` answer (linked usages and importing files).
  - **For v1** the index side is its `inspect_symbol references` answer: callers via `call_edges` (by callee id or `callee_name`), named importers and inheritors. Names are matched case-insensitively, and v1's "multiple symbols, please disambiguate" error is ignored. This is generous to v1, because agents actually got that error for duplicate names.
- **v1 excluded `src-tauri/**` in its own config**, so the Rust files count as missing from the index.
