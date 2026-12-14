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
    command: z.array(z.string()).min(1),
    /** Sent as `initializationOptions`. */
    initialization_options: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()

export type LspServerConfig = z.infer<typeof LspServerSchema>

const LspSchema = z
  .object({
    enabled: z.boolean().default(false),
    /** Pack id → server command. Replaces the defaults entirely when given. */
    servers: z.record(z.string(), LspServerSchema).default(DEFAULT_LSP_SERVERS),
    /** Longest wait for one request, including the server's initial project load. */
    request_timeout_ms: z.number().int().positive().default(30_000),
    /** A server unused for this long is shut down. */
    idle_shutdown_ms: z
      .number()
      .int()
      .positive()
      .default(10 * 60_000),
  })
  .strict()

const SummariesSchema = z
  .object({
    enabled: z.boolean().default(false),
    /**
     * Provider preset (request format, endpoint, model, key variable): `anthropic` (Claude's
     * Messages API), or `openai`, `gemini` and `ollama` (Chat Completions). `base_url`,
     * `model` and `api_key_env` override the preset; `openai` with a `base_url` also covers
     * OpenRouter and local servers.
     */
    provider: z
      .enum(['anthropic', 'openai', 'gemini', 'ollama'])
      .default('anthropic'),
    /** Endpoint; default: the preset's. */
    base_url: z.string().url().optional(),
    model: z.string().optional(),
    /** Name of the environment variable holding the key (never the key itself); default: the preset's (none for ollama). Required only for the preset's own endpoint. */
    api_key_env: z.string().optional(),
    /** Insert summaries into the source as doc comments (source becomes the store). */
    write_to_source: z.boolean().default(false),
    /** Unexported declarations shorter than this are not summarised. */
    min_lines: z.number().int().positive().default(5),
    concurrency: z.number().int().positive().max(32).default(4),
    /** Globs excluded from summarising, on top of test and generated files. */
    exclude_patterns: z.array(z.string()).default([]),
  })
  .strict()

const EmbeddingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    /**
     * Preset (endpoint, model, key variable), each vendor's cheapest embedding model:
     * `ollama` (local, no key), `openai`, `gemini`, `voyage`. All speak OpenAI's
     * `/embeddings` format, so `base_url` can also point at any compatible server.
     */
    provider: z
      .enum(['ollama', 'openai', 'gemini', 'voyage'])
      .default('ollama'),
    /** Endpoint; default: the preset's. */
    base_url: z.string().url().optional(),
    model: z.string().optional(),
    /** Name of the environment variable holding the key; default: the preset's (none for ollama). Required only for the preset's own endpoint. */
    api_key_env: z.string().optional(),
    batch_size: z.number().int().positive().max(512).default(32),
  })
  .strict()

/** Optional enrichment, off by default; core indexing never waits for it. */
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

/** Default size limit for indexed files. Larger files are recorded as skipped. */
export const DEFAULT_MAX_FILE_BYTES = 1024 * 1024

/** Schema of the workspace config file (`<agentic dir>/indexer/config.json`). Unknown keys are rejected so typos fail loudly. */
export const ConfigSchema = z
  .object({
    ignore_patterns: z.array(z.string()).default(DEFAULT_IGNORE_PATTERNS),
    max_file_bytes: z.number().int().positive().default(DEFAULT_MAX_FILE_BYTES),
    test_file_patterns: z
      .array(z.string())
      .default([
        '**/*.{test,spec}.*',
        '**/__tests__/**',
        'tests/**',
        '**/*_test.go',
      ]),
    entry_point_patterns: z
      .array(z.string())
      .default(['**/index.*', '**/main.*', '**/app.*', '**/lib.rs']),
    /** Generated code: still indexed and linked, but ranked after hand-written code and tagged in answers. */
    generated_patterns: z.array(z.string()).default(DEFAULT_GENERATED_PATTERNS),
    debug_logs: z.boolean().default(false),
    addons: AddonsSchema.prefault({}),
  })
  .strict()

export type Config = z.infer<typeof ConfigSchema>
