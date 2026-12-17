import { z } from 'zod'

/** Ignore patterns (gitignore syntax) applied on top of `.gitignore`. They also cover non-git workspaces, where no `.gitignore`-aware listing is available. */
export const DEFAULT_IGNORE_PATTERNS = [
  '.git/',
  '.agentic/',
  'node_modules/',
  '__pycache__/',
  '.venv/',
  'venv/',
  '*.lock',
  'package-lock.json',
]

/** Globs for generated code (code generators' conventional output locations and suffixes). */
export const DEFAULT_GENERATED_PATTERNS = [
  '**/generated/**',
  '**/__generated__/**',
  '**/*.gen.*',
  '**/*_gen.go',
  '**/*.generated.*',
  '**/*_generated.*',
  '**/*.pb.go',
  '**/*.pb.*.go',
  '**/*_pb2.py',
  '**/*_pb2_grpc.py',
  '**/*.g.dart',
  '**/*.freezed.dart',
]

const TS_SERVER = {
  command: ['typescript-language-server', '--stdio'],
  /** No automatic `@types` downloads. */
  initialization_options: { disableAutomaticTypingAcquisition: true },
}

/**
 * Language servers per language pack id; packs sharing a command share one server process.
 * The defaults never build or download anything: rust-analyzer runs no build scripts, proc
 * macros or `cargo check`, and the TypeScript server acquires no typings.
 */
export const DEFAULT_LSP_SERVERS: Record<string, LspServerConfig> = {
  typescript: TS_SERVER,
  tsx: TS_SERVER,
  javascript: TS_SERVER,
  jsx: TS_SERVER,
  python: { command: ['pyright-langserver', '--stdio'] },
  go: { command: ['gopls'] },
  rust: {
    command: ['rust-analyzer'],
    initialization_options: {
      cargo: { buildScripts: { enable: false } },
      procMacro: { enable: false },
      checkOnSave: false,
    },
  },
}

const LspServerSchema = z
  .object({
    command: z
      .array(z.string())
      .min(1)
      .describe('Server command and arguments, e.g. ["gopls"]'),
    initialization_options: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('Sent to the server as `initializationOptions`'),
  })
  .strict()

export type LspServerConfig = z.infer<typeof LspServerSchema>

const LspSchema = z
  .object({
    enabled: z
      .boolean()
      .default(false)
      .describe(
        'Allow `precise` answers from language servers (`references`, `read`)',
      ),
    servers: z
      .record(z.string(), LspServerSchema)
      .default(DEFAULT_LSP_SERVERS)
      .describe(
        'Language pack id → server. Packs with the same server share one process. The defaults build and download nothing (no rust-analyzer build scripts, proc macros or cargo check; no TypeScript typings acquisition)',
      ),
    request_timeout_ms: z
      .number()
      .int()
      .positive()
      .default(30_000)
      .describe(
        "Longest wait for one request, including the server's initial project load",
      ),
    idle_shutdown_ms: z
      .number()
      .int()
      .positive()
      .default(10 * 60_000)
      .describe('A server unused for this long is shut down'),
  })
  .strict()

const keyEnvDescription =
  "Name of the environment variable holding the API key (never the key itself). Default: the preset's. Required only for the preset's own endpoint"

const SummariesSchema = z
  .object({
    enabled: z
      .boolean()
      .default(false)
      .describe(
        'Generate one-line summaries for undocumented declarations in the background',
      ),
    provider: z
      .enum(['anthropic', 'openai', 'gemini', 'ollama'])
      .default('anthropic')
      .describe(
        "Preset (request format, endpoint, model, key variable): anthropic (Claude's Messages API), or openai, gemini and ollama (Chat Completions). openai with a base_url also covers OpenRouter and local servers",
      ),
    base_url: z
      .string()
      .url()
      .optional()
      .describe("API endpoint. Default: the preset's"),
    model: z.string().optional().describe("Model name. Default: the preset's"),
    api_key_env: z.string().optional().describe(keyEnvDescription),
    write_to_source: z
      .boolean()
      .default(false)
      .describe(
        'Also insert summaries into the source as doc comments (the source becomes the store)',
      ),
    min_lines: z
      .number()
      .int()
      .positive()
      .default(5)
      .describe('Unexported declarations shorter than this are not summarised'),
    concurrency: z
      .number()
      .int()
      .positive()
      .max(32)
      .default(4)
      .describe('Model calls in flight at once'),
    exclude_patterns: z
      .array(z.string())
      .default([])
      .describe('Globs never summarised, on top of test and generated files'),
  })
  .strict()

const EmbeddingsSchema = z
  .object({
    enabled: z
      .boolean()
      .default(false)
      .describe(
        'Embed declarations in the background, for `search` mode "semantic"',
      ),
    provider: z
      .enum(['ollama', 'openai', 'gemini', 'voyage'])
      .default('ollama')
      .describe(
        "Preset with each vendor's cheapest embedding model: ollama (local, no key), openai, gemini, voyage. All use OpenAI's /embeddings format, so base_url can point at any compatible server",
      ),
    base_url: z
      .string()
      .url()
      .optional()
      .describe("API endpoint. Default: the preset's"),
    model: z.string().optional().describe("Model name. Default: the preset's"),
    api_key_env: z.string().optional().describe(keyEnvDescription),
    batch_size: z
      .number()
      .int()
      .positive()
      .max(512)
      .default(32)
      .describe('Texts per embedding request'),
  })
  .strict()

const AddonsSchema = z
  .object({
    lsp: LspSchema.prefault({}),
    summaries: SummariesSchema.prefault({}),
    embeddings: EmbeddingsSchema.prefault({}),
  })
  .strict()

export type LspConfig = z.infer<typeof LspSchema>
export type SummariesConfig = z.infer<typeof SummariesSchema>
export type EmbeddingsConfig = z.infer<typeof EmbeddingsSchema>

/**
 * Directory roles for `map`: role → directory names that signal it. The first role whose
 * list holds a directory's own name (its last path segment) wins.
 */
export const DEFAULT_DIRECTORY_ROLES: Record<string, string[]> = {
  tests: ['__tests__', 'test', 'tests', 'spec', 'e2e'],
  docs: ['doc', 'docs', 'documentation'],
  scripts: ['script', 'scripts', 'tools', 'bin'],
  generated: ['generated', 'gen', '__generated__'],
  migrations: ['migration', 'migrations'],
  UI: [
    'component',
    'components',
    'ui',
    'view',
    'views',
    'page',
    'pages',
    'screen',
    'screens',
  ],
  API: [
    'api',
    'route',
    'routes',
    'handler',
    'handlers',
    'controller',
    'controllers',
    'httpapi',
  ],
  'data model': ['model', 'models', 'schema', 'schemas', 'types', 'entities'],
  'shared code': [
    'util',
    'utils',
    'lib',
    'helper',
    'helpers',
    'common',
    'shared',
  ],
  config: ['config', 'configs', 'settings'],
  'entry points': ['cmd'],
}

/** Default size limit for indexed files. Larger files are recorded as skipped. */
export const DEFAULT_MAX_FILE_BYTES = 1024 * 1024

/**
 * Schema of the workspace config file (`<data dir>/config.json`, written by `init`). Unknown
 * keys are rejected so typos fail loudly. Descriptions go into the generated JSON Schema.
 */
export const ConfigSchema = z
  .object({
    $schema: z
      .string()
      .optional()
      .describe(
        'JSON Schema of this file (written by `init`), for editor completion',
      ),
    ignore_patterns: z
      .array(z.string())
      .default(DEFAULT_IGNORE_PATTERNS)
      .describe('Paths never indexed (gitignore syntax), on top of .gitignore'),
    max_file_bytes: z
      .number()
      .int()
      .positive()
      .default(DEFAULT_MAX_FILE_BYTES)
      .describe(
        'Larger files are recorded as skipped. Changing it rebuilds the index',
      ),
    test_file_patterns: z
      .array(z.string())
      .default([
        '**/*.{test,spec}.*',
        '**/__tests__/**',
        'tests/**',
        '**/*_test.go',
      ])
      .describe(
        'Globs for test files (impact analysis, map roles; never summarised)',
      ),
    entry_point_patterns: z
      .array(z.string())
      .default(['**/index.*', '**/main.*', '**/app.*', '**/lib.rs'])
      .describe(
        'Globs for entry points (map; their exports are not reported as dead code)',
      ),
    directory_roles: z
      .record(z.string(), z.array(z.string()))
      .default(DEFAULT_DIRECTORY_ROLES)
      .describe(
        'Roles that map shows for directories: role → directory names that signal it (matched against the last path segment, exactly). The first matching role wins. Replaces the defaults as a whole',
      ),
    generated_patterns: z
      .array(z.string())
      .default(DEFAULT_GENERATED_PATTERNS)
      .describe(
        'Globs for generated code: indexed and linked, but ranked after hand-written code and tagged "(generated)"',
      ),
    debug_logs: z
      .boolean()
      .default(false)
      .describe('Write debug logs to <data dir>/logs/indexer.log'),
    addons: AddonsSchema.prefault({}).describe(
      'Optional enrichment, off by default; indexing never waits for it',
    ),
  })
  .strict()

export type Config = z.infer<typeof ConfigSchema>
