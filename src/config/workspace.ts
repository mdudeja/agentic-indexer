import { join } from 'node:path'
import { z } from 'zod'
import { resolveRoot } from 'src/utils/paths'
import { ConfigSchema, type Config } from './schema'

/** Everything a command needs to know about the workspace it runs on. Passed explicitly; there is no global state. */
export type Workspace = {
  /** Canonical absolute path of the workspace root. */
  root: string
  /** Absolute path of the directory holding v2's config, index and logs. */
  dataDir: string
  config: Config
}

/** Raised when the config file exists but cannot be used. */
export class ConfigError extends Error {
  override name = 'ConfigError'
}

/** Returns the directory (inside the workspace) where v2 keeps its config, index and logs. */
export function dataDirFor(root: string): string {
  return join(root, process.env.IDXR_AGENTIC_DIR || '.agentic', 'indexer')
}

/** Returns the path of the workspace config file. */
export function configPathFor(root: string): string {
  return join(dataDirFor(root), 'config.json')
}

/** Parses config file content. Throws a ConfigError naming every invalid field. */
export function parseConfig(content: string, sourcePath: string): Config {
  let raw: unknown
  try {
    raw = JSON.parse(content)
  } catch (error) {
    throw new ConfigError(
      `${sourcePath} is not valid JSON: ${(error as Error).message}`,
    )
  }
  const result = ConfigSchema.safeParse(raw)
  if (result.success) return result.data
  throw new ConfigError(
    `${sourcePath} is invalid:\n${z.prettifyError(result.error)}`,
  )
}

/** Loads the config file of a workspace, or the defaults when there is none. */
export async function loadConfig(root: string): Promise<Config> {
  const path = configPathFor(root)
  const file = Bun.file(path)
  if (!(await file.exists())) return ConfigSchema.parse({})
  return parseConfig(await file.text(), path)
}

/** Resolves the workspace root and loads its config. */
export async function openWorkspace(cwd: string): Promise<Workspace> {
  const root = resolveRoot(cwd)
  return { root, dataDir: dataDirFor(root), config: await loadConfig(root) }
}
