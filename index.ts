#!/usr/bin/env bun
import { parseArgs } from 'node:util'
import { doctorCommand } from 'src/cli/doctor'
import { isUserFacingError, UsageError } from 'src/cli/errors'
import { indexCommand } from 'src/cli/indexCommand'
import { serveCommand } from 'src/cli/serveCommand'
import { toolCommand, toolUsage } from 'src/cli/toolCommand'
import { watchCommand } from 'src/cli/watchCommand'
import { TOOLS } from 'src/tools'
import { logError } from 'src/utils/logger'
import { version } from './package.json'

const USAGE = `Usage: agentic-indexer <command> [options]

Server and index:
  serve             Serve the tools over MCP (stdio), with the workspace watcher
  index             Bring the index up to date with the working tree
  watch             Run the workspace watcher in the foreground (one leader per workspace)
  doctor            Check the index against the working tree (exit 1 if a target fails)

Tools (same as over MCP; \`agentic-indexer <tool> --help\` lists options):
${TOOLS.map((tool) => `  ${tool.name.padEnd(17)} ${tool.title}`).join('\n')}

Common options:
  --cwd <dir>       Workspace root (default: current directory)
  -v, --version     Print the version
  -h, --help        Print this help

doctor options:
  --json            Print the report as JSON (also for index)
  --v1-db <path>    Check a v1 index database instead of the v2 index
  --no-refresh      Check the v2 index as stored, without updating it first
  --examples <n>    Examples shown per failing target (default 10)`

/** Dispatches to a command; returns the exit code. */
async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv
  if (command === '-v' || command === '--version') {
    console.log(`agentic-indexer ${version}`)
    return 0
  }
  if (!command || command === '-h' || command === '--help') {
    console.log(USAGE)
    return command ? 0 : 2
  }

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
      'v1-db': { type: 'string' },
      'no-refresh': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      examples: { type: 'string' },
    },
    strict: true,
  })
  const cwd = values.cwd ?? process.cwd()
  switch (command) {
    case 'serve':
      return serveCommand({ cwd })
    case 'index':
      return indexCommand({ cwd, json: values.json })
    case 'watch':
      return watchCommand({ cwd })
    case 'doctor':
      return doctorCommand({
        cwd,
        v1Db: values['v1-db'],
        json: values.json,
        noRefresh: values['no-refresh'],
        examples: parsePositiveInt(values.examples, 10),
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
