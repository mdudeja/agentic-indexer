import { javascriptPack, jsxPack } from './javascript/pack'
import { PackRegistry } from './registry'
import type { LanguagePack } from './types'
import { tsxPack, typescriptPack } from './typescript/pack'
import { pythonPack } from './python/pack'
import { goPack } from './go/pack'
import { rustPack } from './rust/pack'
import { BASELINE_PACKS } from './baseline'

/** First-class packs: full queries, fixtures and import resolution. */
export const FIRST_CLASS_PACKS: LanguagePack[] = [
  javascriptPack,
  jsxPack,
  typescriptPack,
  tsxPack,
  pythonPack,
  goPack,
  rustPack,
]

/** Every pack the indexer ships. */
export const ALL_PACKS: LanguagePack[] = [
  ...FIRST_CLASS_PACKS,
  ...BASELINE_PACKS,
]

let registry: PackRegistry | null = null

/** The process-wide registry of all packs (grammars load lazily). */
export function defaultRegistry(): PackRegistry {
  registry ??= new PackRegistry(ALL_PACKS)
  return registry
}

export { PackRegistry } from './registry'
export type { LanguagePack } from './types'
