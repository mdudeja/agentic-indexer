/**
 * `agentic-indexer hint`: a pre-tool hook for agents (Claude Code `PreToolUse`, matcher
 * `Grep|Bash`). When the agent is about to text-search for an identifier, it adds a note
 * pointing at `references` and `search`. It never blocks or approves a call, and prints
 * nothing (exit 0) for anything else, including input it cannot read.
 */

/** Identifier-like: `fooBar`, `Repo.save`, `snake_case`. */
const IDENTIFIER = /^[A-Za-z_][\w.]*$/
const MIN_LENGTH = 3
const SEARCH_COMMANDS = new Set(['grep', 'egrep', 'rg', 'ag', 'ack'])
/** Options whose value is the next argument (the pattern for `-e`/`--regexp`). */
const VALUE_OPTIONS = new Set([
  '-e',
  '--regexp',
  '-f',
  '--file',
  '-g',
  '--glob',
  '--iglob',
  '-t',
  '--type',
  '-T',
  '--type-not',
  '-A',
  '-B',
  '-C',
  '-m',
  '--max-count',
  '--include',
  '--exclude',
  '--exclude-dir',
  '-j',
  '--threads',
  '-M',
  '--max-columns',
])
const PATTERN_OPTIONS = new Set(['-e', '--regexp'])

/** The hook's answer for one stdin payload, or null to stay silent. */
export function hintFor(stdin: string): string | null {
  const name = searchedIdentifier(parseJson(stdin))
  if (!name) return null
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      additionalContext: hintText(name),
    },
  })
}

/** Factual wording: hook context is read as data, not as orders. */
export function hintText(name: string): string {
  const short = name.split('.').at(-1)!
  return `agentic-indexer (MCP server of this workspace) has symbol-level answers for "${name}": \`references ${short}\` lists its usages linked through imports, grouped by confidence, with text mentions; \`search ${short}\` finds its declaration. Both read the current files on disk.`
}

/** The identifier a Grep call or a grep/rg command searches for, or null. */
export function searchedIdentifier(payload: unknown): string | null {
  if (!isRecord(payload) || !isRecord(payload.tool_input)) return null
  const input = payload.tool_input
  if (payload.tool_name === 'Grep' && typeof input.pattern === 'string')
    return identifier(input.pattern)
  if (payload.tool_name === 'Bash' && typeof input.command === 'string')
    return commandPattern(input.command)
  return null
}

/** The pattern of the first grep-like command that starts a pipeline (not `x | grep y`, which filters output). */
export function commandPattern(command: string): string | null {
  for (const words of pipelineHeads(command)) {
    const [program, ...args] = words
    const name = program?.split('/').at(-1)
    if (!name) continue
    if (name === 'git' && args[0] === 'grep')
      return identifier(patternArg(args.slice(1)))
    if (SEARCH_COMMANDS.has(name)) return identifier(patternArg(args))
  }
  return null
}

/** The words of each command that starts a pipeline: after `;`, `&&`, `||` or a newline, never after `|`. */
function pipelineHeads(command: string): string[][] {
  const heads: string[][] = []
  let words: string[] = []
  let head = true
  const end = (nextIsHead: boolean) => {
    if (head && words.length) heads.push(words)
    words = []
    head = nextIsHead
  }
  for (const token of tokenize(command)) {
    if (token === '|') end(false)
    else if ([';', '&&', '||', '\n', '&'].includes(token)) end(true)
    else words.push(token)
  }
  end(true)
  return heads
}

/** Shell-like words and operators; quotes are removed, `\` escapes the next character. */
export function tokenize(command: string): string[] {
  const tokens: string[] = []
  let word: string | null = null
  const push = () => {
    if (word !== null) tokens.push(word)
    word = null
  }
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (c === "'" || c === '"') {
      const close = command.indexOf(c, i + 1)
      const stop = close < 0 ? command.length : close
      word = (word ?? '') + command.slice(i + 1, stop)
      i = stop
    } else if (c === '\\' && i + 1 < command.length) {
      word = (word ?? '') + command[++i]
    } else if (c === '\n' || c === ';') {
      push()
      tokens.push(c)
    } else if (c === '|' || c === '&') {
      push()
      const double = command[i + 1] === c
      tokens.push(double ? c + c : c)
      if (double) i++
    } else if (/\s/.test(c)) {
      push()
    } else {
      word = (word ?? '') + c
    }
  }
  push()
  return tokens
}

/** The pattern argument: the value of `-e`, else the first non-option argument. */
function patternArg(args: string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--') return args[i + 1] ?? null
    if (PATTERN_OPTIONS.has(arg)) return args[i + 1] ?? null
    if (arg.startsWith('--regexp=')) return arg.slice('--regexp='.length)
    if (VALUE_OPTIONS.has(arg)) {
      i++
      continue
    }
    if (arg.startsWith('-')) continue
    return arg
  }
  return null
}

/** The identifier in a search pattern (word-boundary markers allowed), or null for regexes and prose. */
function identifier(pattern: string | null): string | null {
  if (!pattern) return null
  const bare = pattern.replace(/^\\b|\\b$/g, '').replace(/^\\<|\\>$/g, '')
  if (bare.length < MIN_LENGTH || !IDENTIFIER.test(bare)) return null
  if (bare.startsWith('.') || bare.endsWith('.') || bare.includes('..'))
    return null
  return bare
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Reads the hook payload from stdin and prints a hint when there is one. Always exits 0. */
export async function hintCommand(): Promise<number> {
  try {
    const hint = hintFor(await Bun.stdin.text())
    if (hint) console.log(hint)
  } catch {
    // A hook must stay invisible when it has nothing to say.
  }
  return 0
}
