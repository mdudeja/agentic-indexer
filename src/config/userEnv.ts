import { homedir } from 'node:os'
import { join } from 'node:path'

type Env = Record<string, string | undefined>

/**
 * The per-user env file: `$IDXR_ENV_FILE`, else `$XDG_CONFIG_HOME/agentic-indexer/.env`
 * (`~/.config/agentic-indexer/.env`). It holds API keys and `IDXR_*` settings outside every
 * repository, so neither this checkout nor the indexed workspace carries secrets.
 */
export function userEnvPath(env: Env = process.env): string {
  if (env.IDXR_ENV_FILE) return env.IDXR_ENV_FILE
  const configHome = env.XDG_CONFIG_HOME || join(homedir(), '.config')
  return join(configHome, 'agentic-indexer', '.env')
}

/**
 * Loads the per-user env file into `env`. Variables that are already set (the shell, an MCP
 * client's `env` block) win. Returns the names that were set from the file; a missing file
 * sets nothing.
 */
export async function loadUserEnv(
  path = userEnvPath(),
  env: Env = process.env,
): Promise<string[]> {
  const file = Bun.file(path)
  if (!(await file.exists())) return []
  const loaded: string[] = []
  for (const [name, value] of parseEnv(await file.text())) {
    if (env[name] !== undefined) continue
    env[name] = value
    loaded.push(name)
  }
  return loaded
}

const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/

/**
 * Parses dotenv text: `NAME=value`, optional `export`, `#` comments, single quotes (literal),
 * double quotes (`\n`, `\t`, `\"` and `\\` escapes) and unquoted values ending at ` #`.
 */
export function parseEnv(text: string): [string, string][] {
  const entries: [string, string][] = []
  for (const line of text.split(/\r?\n/)) {
    const match = LINE.exec(line)
    if (!match) continue
    entries.push([match[1]!, unquote(match[2]!)])
  }
  return entries
}

function unquote(raw: string): string {
  if (raw[0] === "'") {
    const end = raw.indexOf("'", 1)
    if (end > 0) return raw.slice(1, end)
  }
  if (raw[0] === '"') {
    const end = closingQuote(raw)
    if (end > 0)
      return raw
        .slice(1, end)
        .replace(/\\([nt"\\])/g, (_, c: string) =>
          c === 'n' ? '\n' : c === 't' ? '\t' : c,
        )
  }
  return raw.replace(/\s+#.*$/, '')
}

/** Index of the closing double quote, skipping escaped characters; -1 when unterminated. */
function closingQuote(raw: string): number {
  for (let i = 1; i < raw.length; i++) {
    if (raw[i] === '\\') {
      i++
      continue
    }
    if (raw[i] === '"') return i
  }
  return -1
}
