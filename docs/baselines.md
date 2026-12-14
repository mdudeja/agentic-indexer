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

### How the numbers are measured

- **Ground truth comes from outside the index.** Declarations are found by the regex oracles in `src/core/doctor/oracles.ts`, not by tree-sitter, so the extractor is never graded against itself.
- **Wrong line:** in files whose hash matches, a symbol counts as wrong if its name is not on its recorded line. v1 records some multi-declarator `let` statements at the declaration line rather than the name line, and those count too.
- **Usage recall** is counted over (symbol, file) pairs.
  - The text side is the set of first-class files that mention an exported symbol's name as a whole word. It excludes the defining file and any file that declares the same name itself.
  - The index side is v1's `inspect_symbol references` answer: callers via `call_edges` (by callee id or `callee_name`), named importers and inheritors. Names are matched case-insensitively, and v1's "multiple symbols, please disambiguate" error is ignored. This is generous to v1, because agents actually got that error for duplicate names.
  - The plan's earlier figure (68% of using files) came from a different, file-level sampling. The pair-level number here is the one later phases must beat.
- **v1 excluded `src-tauri/**` in its own config**, so the Rust files count as missing from the index.
