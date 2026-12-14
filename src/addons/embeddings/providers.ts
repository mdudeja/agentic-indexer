import type { EmbeddingsConfig } from 'src/config/schema'
import { apiKeyFor, postJson, trimSlash, type RetryOptions } from '../http'

/** A model turning texts into vectors. */
export type EmbeddingProvider = {
  /** Stored with every vector (`model@host`), so vectors of different models never mix. */
  readonly model: string
  /** One normalised vector per text, in order. Throws on API errors. */
  embed(texts: string[]): Promise<Float32Array[]>
}

/**
 * Embedding presets: endpoint, model and key variable, each overridable in config. All speak
 * OpenAI's `/embeddings` format. Models are each vendor's cheapest: embedding needs no
 * reasoning, and the texts are short (signature plus one sentence).
 */
export const EMBEDDING_PROVIDERS = {
  ollama: {
    baseUrl: 'http://localhost:11434/v1',
    model: 'nomic-embed-text',
    keyEnv: null,
  },
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    model: 'text-embedding-3-small',
    keyEnv: 'IDXR_OPENAI_API_KEY',
  },
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-embedding-001',
    keyEnv: 'IDXR_GEMINI_API_KEY',
  },
  /** Voyage AI, the embeddings provider Anthropic recommends (Anthropic has no embeddings API). */
  voyage: {
    baseUrl: 'https://api.voyageai.com/v1',
    model: 'voyage-3.5-lite',
    keyEnv: 'IDXR_VOYAGE_API_KEY',
  },
} as const satisfies Record<
  EmbeddingsConfig['provider'],
  { baseUrl: string; model: string; keyEnv: string | null }
>

/** Builds the provider from config: the preset's defaults, overridden by `base_url`, `model` and `api_key_env`. */
export function createEmbeddingProvider(
  config: EmbeddingsConfig,
  env: Record<string, string | undefined> = process.env,
  retry?: RetryOptions,
): EmbeddingProvider {
  const preset = EMBEDDING_PROVIDERS[config.provider]
  const baseUrl = trimSlash(config.base_url ?? preset.baseUrl)
  const model = config.model ?? preset.model
  const keyEnv = config.api_key_env ?? preset.keyEnv
  const key = keyEnv ? apiKeyFor(keyEnv, baseUrl, preset.baseUrl, env) : null
  return {
    model: `${model}@${new URL(baseUrl).host}`,
    async embed(texts) {
      const data = await postJson<{
        data?: { index: number; embedding: number[] }[]
      }>(
        `${baseUrl}/embeddings`,
        key ? { authorization: `Bearer ${key}` } : {},
        { model, input: texts },
        retry,
      )
      const items = [...(data.data ?? [])].sort((a, b) => a.index - b.index)
      if (items.length !== texts.length)
        throw new Error(
          `${new URL(baseUrl).host} returned ${items.length} vectors for ${texts.length} texts`,
        )
      return items.map((item) => normalize(item.embedding))
    },
  }
}

/** Unit-length float32 copy of a vector, so similarity is a dot product. */
export function normalize(vector: number[]): Float32Array {
  const out = Float32Array.from(vector)
  let norm = 0
  for (const v of out) norm += v * v
  norm = Math.sqrt(norm) || 1
  for (let i = 0; i < out.length; i++) out[i]! /= norm
  return out
}

export function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) sum += a[i]! * b[i]!
  return sum
}
