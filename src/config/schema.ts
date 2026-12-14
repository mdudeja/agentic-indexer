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
    debug_logs: z.boolean().default(false),
  })
  .strict()

export type Config = z.infer<typeof ConfigSchema>
