import type { IndexContext } from 'src/core/context'
import type { SymbolRow } from 'src/store/schema'
import {
  createEmbeddingProvider,
  dot,
  type EmbeddingProvider,
} from './providers'
import { symbolsByTextHash } from './job'

export type SemanticHit = { symbol: SymbolRow; score: number }

export type SemanticResult =
  | { ok: true; hits: SemanticHit[]; embedded: number; total: number }
  | { ok: false; reason: string }

/**
 * Symbols whose embedded text is closest to the query (cosine similarity, brute force over
 * the stored vectors: a few thousand per repository, a few milliseconds). Vectors of texts
 * that no longer match any symbol are ignored.
 */
export async function semanticSearch(
  ctx: IndexContext,
  query: string,
  limit: number,
  provider?: EmbeddingProvider,
): Promise<SemanticResult> {
  const config = ctx.ws.config.addons.embeddings
  if (!config.enabled && !provider)
    return {
      ok: false,
      reason:
        'semantic search needs embeddings (set addons.embeddings.enabled in config.json)',
    }
  let model: EmbeddingProvider
  try {
    model = provider ?? createEmbeddingProvider(config)
  } catch (error) {
    return { ok: false, reason: (error as Error).message }
  }
  const current = symbolsByTextHash(ctx)
  const vectors = ctx.store
    .embeddingsFor(model.model)
    .filter((row) => current.has(row.textHash))
  if (vectors.length === 0)
    return {
      ok: false,
      reason: `no embeddings stored yet for ${model.model}; they are built in the background by \`serve\`/\`watch\`, or run \`enrich\``,
    }
  let queryVector: Float32Array
  try {
    ;[queryVector] = (await model.embed([query])) as [Float32Array]
  } catch (error) {
    return {
      ok: false,
      reason: `could not embed the query: ${(error as Error).message}`,
    }
  }
  const hits = vectors
    .map((row) => ({ row, score: dot(queryVector, row.vector) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .flatMap(({ row, score }) =>
      current.get(row.textHash)!.symbols.map((symbol) => ({ symbol, score })),
    )
    .slice(0, limit)
  return { ok: true, hits, embedded: vectors.length, total: current.size }
}
