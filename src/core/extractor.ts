import type { DocCommentStyle } from 'src/languages/types'
import type { FileFacts } from 'src/store/schema'

/** Facts for one file, plus a note when the file parsed with recoverable syntax errors (stored in `files.error`). */
export type ExtractResult = { facts: FileFacts; warning: string | null }

/** Where an import specifier points, as far as the workspace is concerned. */
export type ResolvedImport =
  /** A workspace file (workspace-relative path). */
  | { kind: 'file'; path: string }
  /** A workspace directory acting as a package (Go packages, Python namespace packages). */
  | { kind: 'directory'; path: string }
  /** Outside the workspace: dependency, standard library or built-in. */
  | { kind: 'external' }
  /** Could not be resolved. */
  | { kind: 'unresolved' }

/**
 * Turns a file's text into per-file facts. Implemented by the language-pack registry (Phase 3).
 * `version` must change whenever extraction output may change: it is part of the store's
 * index version, so a new version rebuilds the index.
 */
export interface Extractor {
  readonly version: string
  /** Language id for a workspace-relative path, or null when no pack handles it (the file is stored as `text_only`). */
  languageFor(path: string): string | null
  /** Extracts facts; throws when the file cannot be parsed at all (stored as `parse_error`). */
  extract(path: string, text: string, language: string): Promise<ExtractResult>
  /** Resolves an import of `fromPath` (query time). Absent or `unresolved` when the language has no resolver. */
  resolveImport?(
    fromPath: string,
    specifier: string,
    root: string,
  ): ResolvedImport
  /** `directory` when files in the same directory share names without imports (Go packages). */
  packageScope?(path: string): 'directory' | null
  /** How a doc comment is written into a file of this language, or null when it cannot be. */
  docCommentFor?(path: string): DocCommentStyle | null
}

/** Extractor with no language packs: every text file is stored as `text_only`. */
export const TEXT_ONLY_EXTRACTOR: Extractor = {
  version: 'text-only/1',
  languageFor: () => null,
  extract: async () => {
    throw new Error('TEXT_ONLY_EXTRACTOR handles no language')
  },
}
