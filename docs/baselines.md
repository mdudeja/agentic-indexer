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

## How the numbers are measured

- **Ground truth comes from outside the index.** Declarations are found by the regex oracles in `src/core/doctor/oracles.ts`, not by tree-sitter, so the extractor is never graded against itself.
- **Wrong line:** in files whose hash matches, a symbol counts as wrong if its name is not on its recorded line. v1 records some multi-declarator `let` statements at the declaration line rather than the name line, and those count too.
- **Usage recall** is counted over (symbol, file) pairs.
  - The text side is the set of first-class files that mention an exported symbol's name as a whole word. It excludes the defining file and any file that declares the same name itself.
  - For v2 the index side is currently raw name matching over `refs` and `imports` (`StoreIndexReader.usageFiles`), and will become the `references` tool's answer in Phase 4.
  - For v1 the index side is its `inspect_symbol references` answer: callers via `call_edges` (by callee id or `callee_name`), named importers and inheritors. Names are matched case-insensitively, and v1's "multiple symbols, please disambiguate" error is ignored. This is generous to v1, because agents actually got that error for duplicate names.
  - The plan's earlier figure (68% of using files) came from a different, file-level sampling. The pair-level number here is the one later phases must beat.
- **v1 excluded `src-tauri/**` in its own config**, so the Rust files count as missing from the index.
