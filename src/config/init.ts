import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { ConfigError, configPathFor, dataDirFor } from './workspace'
import { ConfigSchema } from './schema'
import { resolveRoot } from 'src/utils/paths'

/** File name of the JSON Schema written next to `config.json`. */
export const SCHEMA_FILE = 'config.schema.json'

export type InitResult = {
  configPath: string
  schemaPath: string
  /** False when `config.json` did not exist before. */
  existed: boolean
  /** Dotted paths of settings added with their defaults (existing configs only). */
  added: string[]
  /** Dotted paths of settings the schema no longer has, dropped from the file. */
  removed: string[]
}

/** The JSON Schema of `config.json`, generated from `ConfigSchema` (descriptions and defaults included). */
export function configJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(ConfigSchema, {
    io: 'input',
    target: 'draft-7',
  }) as Record<string, unknown>
}

/**
 * Creates the data directory and writes `config.schema.json` and `config.json`. A new config
 * holds every setting at its default. An existing one keeps the user's values, gains settings
 * added since (with defaults) and loses settings the schema no longer has. An invalid existing
 * config is reported and left untouched.
 */
export async function initWorkspace(cwd: string): Promise<InitResult> {
  const root = resolveRoot(cwd)
  const dataDir = dataDirFor(root)
  const configPath = configPathFor(root)
  const schemaPath = join(dataDir, SCHEMA_FILE)
  const file = Bun.file(configPath)
  const existed = await file.exists()
  const user = existed ? await readJson(configPath) : {}
  const result: InitResult = {
    configPath,
    schemaPath,
    existed,
    added: [],
    removed: [],
  }
  const merged = mergeWithDefaults(
    ConfigSchema,
    user,
    ConfigSchema.parse({}),
    '',
    existed ? result : null,
  ) as Record<string, unknown>
  const valid = ConfigSchema.safeParse(merged)
  if (!valid.success)
    throw new ConfigError(
      `${configPath} is invalid; fix it and run init again:\n${z.prettifyError(valid.error)}`,
    )
  await mkdir(dataDir, { recursive: true })
  await Bun.write(
    schemaPath,
    `${JSON.stringify(configJsonSchema(), null, 2)}\n`,
  )
  const { $schema: _old, ...settings } = merged
  await Bun.write(
    configPath,
    `${JSON.stringify({ $schema: `./${SCHEMA_FILE}`, ...settings }, null, 2)}\n`,
  )
  return result
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await Bun.file(path).text())
  } catch (error) {
    throw new ConfigError(
      `${path} is not valid JSON: ${(error as Error).message}; fix it and run init again`,
    )
  }
}

type Changes = Pick<InitResult, 'added' | 'removed'>

/**
 * The user's config completed with defaults, in schema order. Objects in the schema are
 * merged key by key; anything else (arrays, records such as `addons.lsp.servers`, scalars)
 * is taken whole from the user when present.
 */
function mergeWithDefaults(
  schema: z.ZodType,
  user: unknown,
  defaults: unknown,
  path: string,
  changes: Changes | null,
): unknown {
  const shape = objectShape(schema)
  if (!shape) return user !== undefined ? user : defaults
  const given = isPlainObject(user) ? user : {}
  const fallback = isPlainObject(defaults) ? defaults : {}
  for (const key of Object.keys(given))
    if (!(key in shape)) changes?.removed.push(`${path}${key}`)
  const merged: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(shape)) {
    if (!(key in given) && fallback[key] !== undefined)
      changes?.added.push(`${path}${key}`)
    const value = mergeWithDefaults(
      field,
      given[key],
      fallback[key],
      `${path}${key}.`,
      key in given ? changes : null,
    )
    if (value !== undefined) merged[key] = value
  }
  return merged
}

/** The shape of an object schema, looking through optional/default/prefault wrappers. */
function objectShape(schema: z.ZodType): Record<string, z.ZodType> | null {
  let def = (schema as unknown as { _zod: { def: ZodDef } })._zod.def
  while (def.innerType) def = def.innerType._zod.def
  return def.type === 'object' ? (def.shape ?? null) : null
}

type ZodDef = {
  type: string
  innerType?: { _zod: { def: ZodDef } }
  shape?: Record<string, z.ZodType>
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
