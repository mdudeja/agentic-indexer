#!/usr/bin/env bun
import { parseArgs } from 'node:util'
import { doctorCommand } from 'src/cli/doctor'
import { isUserFacingError, UsageError } from 'src/cli/errors'
import { indexCommand } from 'src/cli/indexCommand'
import { watchCommand } from 'src/cli/watchCommand'
import { logError } from 'src/utils/logger'
import { version } from './package.json'

const USAGE = `Usage: agentic-indexer <command> [options]

Commands:
  index             Bring the index up to date with the working tree
  watch             Run the workspace watcher in the foreground (one leader per workspace)
  doctor            Check the index against the working tree (exit 1 if a target fails)

Options:
  --cwd <dir>       Workspace root (default: current directory)
  --json            index, doctor: print JSON
  --v1-db <path>    doctor: check a v1 index database instead of the v2 index
  --no-refresh      doctor: check the v2 index as stored, without updating it first
  --examples <n>    doctor: examples shown per failing target (default 10)
  -v, --version     Print the version
  -h, --help        Print this help`

/** Parses arguments and dispatches to a command; returns the exit code. */
async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      cwd: { type: 'string' },
      'v1-db': { type: 'string' },
      'no-refresh': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      examples: { type: 'string' },
      version: { type: 'boolean', short: 'v' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: true,
    strict: true,
  })

  if (values.version) {
    console.log(`agentic-indexer ${version}`)
    return 0
  }
  const [command] = positionals
  if (values.help || !command) {
    console.log(USAGE)
    return values.help ? 0 : 2
  }

  const cwd = values.cwd ?? process.cwd()
  switch (command) {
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
  } else {
    logError('Command failed', error)
  }
  process.exitCode = 1
}
