import type { FileFacts } from 'src/store/schema'

/**
 * Turns a file's text into per-file facts. Implemented by the language-pack registry (Phase 3).
 * `version` must change whenever extraction output may change: it is part of the store's
 * index version, so a new version rebuilds the index.
 */
export interface Extractor {
  readonly version: string
  /** Language id for a workspace-relative path, or null when no pack handles it (the file is stored as `text_only`). */
  languageFor(path: string): string | null
  /** Extracts facts; throws when the file cannot be parsed (stored as `parse_error`). */
  extract(path: string, text: string, language: string): Promise<FileFacts>
}

/** Extractor with no language packs: every text file is stored as `text_only`. */
export const TEXT_ONLY_EXTRACTOR: Extractor = {
  version: 'text-only/1',
  languageFor: () => null,
  extract: async () => {
    throw new Error('TEXT_ONLY_EXTRACTOR handles no language')
  },
}
