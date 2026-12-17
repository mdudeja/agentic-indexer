---
name: agentic-indexer
description: Navigate and change code through the agentic-indexer tools instead of grep, find, cat and sed. Use when exploring an unfamiliar codebase, tracing how something works, planning or reviewing a change, renaming, moving or deleting a symbol, looking for dead code, or reviewing what changed after a multi-file edit or on a branch.
---

# Working with agentic-indexer

agentic-indexer keeps a symbol-level index of the workspace and checks every answer against the files on disk, so its answers are current. Its tools come from the `agentic-indexer` MCP server, and the same tools run from the shell as `agentic-indexer <tool>`.

Calls below are written in CLI form. Over MCP, pass the same fields: `--mode impact` is `mode: "impact"`, and the first word after the tool name is the main argument (`target`, `query` or `since`).

Symbols are addressed by **handles**: `path#Name`, or `path#Class.method` for a member. `search`, `outline` and `references` print them, and every tool accepts them. A bare name also works; when it matches several symbols the best one is used and the rest are listed.

## Recipes

### 1. Orientation in an unfamiliar codebase

1. `map`: languages, directories and their roles, entry points, most-used symbols. Narrow it with `map --path src/core`. For a person who wants a picture, `map --format mermaid` draws how the directories depend on each other. `map --format json` outputs the information in JSON format for programmatic consumption. `map --format dot` outputs the information in Graphviz DOT format which is suitable for larger diagrams.
2. `outline <dir>` on the directory that matters, with `--docs` for one-line descriptions.
3. `read path#Symbol` for the declarations you need. Read symbols, not whole files.

### 2. Before changing, renaming or deleting a symbol

1. `references <handle>`. The `imported` and `same-package` groups are real links. The `name-only` group lists same-name matches that may be unrelated or may be uses the index cannot follow: check each one before deciding.
2. `graph <handle> --mode impact`: the files that depend on it, and the tests among them.
3. Make the change, then run the listed tests.

### 3. Tracing behaviour

1. `search <name> --mode symbol` to find the entry point, or plain `search <text>` for a string or log message.
2. `graph <handle> --direction callees` to see what it calls, and `--direction callers` to see who calls it. Raise `--depth` to go further.
3. `read <handle>` for each step that matters.

### 4. Clean-up

1. `analyze --mode dead` lists declarations with no linked users, grouped by confidence.
2. For each candidate, run `references <handle> --text-mentions`. A text mention (a config key, a string, a dynamic import) can mean it is still used.
3. Delete only what has neither links nor plausible mentions.

### 5. After a multi-file change

1. `changes`: the changed files in a reading order, each before the files that use it. It lists the changed declarations per file, the changed tests with the file they test, and the tests to run.
2. `changes main` reviews everything since a branch, and `changes <sha>` since any commit.
3. `changes --format mermaid` draws the same graph for a PR description, and `changes --format dot` draws it with Graphviz when there are many files.
4. `changes --format json` outputs the changes in JSON format for editors to consume programmatically.

### 6. An answer looks wrong or incomplete

1. `status`: files still pending, files that failed to parse, the watcher.
2. `status --doctor` checks the index against disk and reports what is off.
3. Until it is fixed, `search` still works as a text search of every file.
