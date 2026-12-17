#!/usr/bin/env -S bun --no-env-file
import { parseArgs } from 'node:util'
import { doctorCommand } from 'src/cli/doctor'
import { enrichCommand } from 'src/cli/enrichCommand'
import { isUserFacingError, UsageError } from 'src/cli/errors'
import { indexCommand } from 'src/cli/indexCommand'
import { hintCommand } from 'src/cli/hint'
import { initCommand } from 'src/cli/initCommand'
import { instructionsCommand, skillCommand } from 'src/cli/instructionsCommand'
import { serveCommand } from 'src/cli/serveCommand'
import { toolCommand, toolUsage } from 'src/cli/toolCommand'
import { watchCommand } from 'src/cli/watchCommand'
import { TOOLS } from 'src/tools'
import { loadUserEnv } from 'src/config/userEnv'
import { logError, parseLogLevel, setLogLevel } from 'src/utils/logger'
import { version } from './package.json'

const USAGE = `Usage: agentic-indexer <command> [options]

Setup:
  init              Create the data directory and config.json (with its JSON Schema); run it
                    first. Run it again after upgrading: your settings are kept, new ones added

Server and index:
  serve             Serve the tools over MCP (stdio), with the workspace watcher
  index             Bring the index up to date with the working tree
  watch             Run the workspace watcher in the foreground (one leader per workspace)
  doctor            Check the index against the working tree (exit 1 if a target fails)
  enrich            Run the enabled add-on jobs once: summaries, then embeddings

Help your agent use it (no workspace needed):
  instructions      Print a Markdown snippet for CLAUDE.md, AGENTS.md or GEMINI.md
  skill             Print the path of the bundled agent skill (symlink it into your skills)
  hint              Pre-tool hook: reads the hook JSON on stdin and, for a text search of an
                    identifier, adds a note about references/search. Never blocks

Tools (same as over MCP; \`agentic-indexer <tool> --help\` lists options):
${TOOLS.map((tool) => `  ${tool.name.padEnd(17)} ${tool.title}`).join('\n')}

Common options:
  --cwd <dir>       Workspace root (default: current directory)
  -v, --version     Print the version
  -h, --help        Print this help

doctor options:
  --json            Print the report as JSON (also for index)
  --no-refresh      Check the index as stored, without updating it first
  --examples <n>    Examples shown per failing target (default 10)

enrich options:
  --summaries       Run the summaries job (even if disabled in config)
  --embeddings      Run the embeddings job (even if disabled in config)
  --limit <n>       At most n model calls (summaries) or texts (embeddings)
  --dry-run         Only count what would be sent to the model
  --json            Print the report as JSON`

/** Commands that take no options and read no workspace or config. */
const STANDALONE_COMMANDS: Record<string, () => number | Promise<number>> = {
  instructions: instructionsCommand,
  skill: skillCommand,
  hint: hintCommand,
}

/** Dispatches to a command; returns the exit code. */
async function main(argv: string[]): Promise<number> {
  await loadUserEnv()
  setLogLevel(parseLogLevel(process.env.IDXR_LOG_LEVEL))
  const [command, ...rest] = argv
  if (command === '-v' || command === '--version') {
    console.log(`agentic-indexer ${version}`)
    return 0
  }
  if (!command || command === '-h' || command === '--help') {
    console.log(USAGE)
    return command ? 0 : 2
  }

  const standalone = STANDALONE_COMMANDS[command]
  if (standalone) return standalone()

  const tool = TOOLS.find((t) => t.name === command)
  if (tool) {
    if (rest.includes('-h') || rest.includes('--help')) {
      console.log(toolUsage(tool))
      return 0
    }
    return toolCommand(tool, rest)
  }

  const { values } = parseArgs({
    args: rest,
    options: {
      cwd: { type: 'string' },
      'no-refresh': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      examples: { type: 'string' },
      summaries: { type: 'boolean', default: false },
      embeddings: { type: 'boolean', default: false },
      limit: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
    strict: true,
  })
  const cwd = values.cwd ?? process.cwd()
  switch (command) {
    case 'init':
      return initCommand({ cwd })
    case 'serve':
      return serveCommand({ cwd })
    case 'index':
      return indexCommand({ cwd, json: values.json })
    case 'watch':
      return watchCommand({ cwd })
    case 'doctor':
      return doctorCommand({
        cwd,
        json: values.json,
        noRefresh: values['no-refresh'],
        examples: parsePositiveInt(values.examples, 10),
      })
    case 'enrich':
      return enrichCommand({
        cwd,
        summaries: values.summaries,
        embeddings: values.embeddings,
        limit:
          values.limit === undefined
            ? undefined
            : parsePositiveInt(values.limit, 0),
        dryRun: values['dry-run'],
        json: values.json,
      })
    default:
      console.error(`Unknown command: ${command}\n\n${USAGE}`)
      return 2
  }
}

/** Parses an optional positive integer flag. */
function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0)
    throw new UsageError(`Expected a positive integer, got "${value}".`)
  return parsed
}

try {
  process.exitCode = await main(Bun.argv.slice(2))
} catch (error) {
  if (isUserFacingError(error)) {
    console.error(error.message)
  } else if (error instanceof Error && error.name === 'ZodError') {
    console.error(`Invalid input: ${error.message}`)
  } else {
    logError('Command failed', error)
  }
  process.exitCode = 1
}
