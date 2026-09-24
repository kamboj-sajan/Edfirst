/**
 * Gemini embeddings.
 *
 * The dimension is configurable because the model supports it, but the default
 * is deliberately NOT the model's own default of 3072. pgvector stores vectors
 * up to 16,000 dimensions while its HNSW and IVFFlat indexes only support
 * 2,000 — so a 3072-dimension column works perfectly in testing on a small
 * table, then cannot be indexed, and retrieval quietly degrades to a
 * sequential scan as the corpus grows. 768 stays well inside the limit and
 * Google's own guidance is that the smaller sizes sacrifice little quality.
 */
import { GoogleGenAI } from '@google/genai';
import type { EmbeddingProvider, ProviderOrigin } from '@edfirst/core';

export interface GeminiEmbeddingOptions {
  apiKey: string;
  model?: string;
  dimensions?: number;
  /**
   * Cosine similarity above which two questions are treated as the same
   * question. Meaningful only in this embedding space — it must be re-tuned if
   * the model changes, which is why it travels with the provider.
   */
  similarityThreshold?: number;
}

export const GEMINI_DEFAULT_EMBEDDING_MODEL = 'gemini-embedding-2';
export const GEMINI_DEFAULT_DIMENSIONS = 768;

/** Indexable ceiling for pgvector's HNSW and IVFFlat index types. */
export const PGVECTOR_INDEXABLE_DIMENSIONS = 2000;

export function createGeminiEmbeddingProvider(opts: GeminiEmbeddingOptions): EmbeddingProvider {
  if (!opts.apiKey) {
    throw new Error('EDFIRST_GEMINI_API_KEY is required for embeddings when EDFIRST_PROVIDERS=selfhost.');
  }
  const model = opts.model || GEMINI_DEFAULT_EMBEDDING_MODEL;
  const dimensions = opts.dimensions ?? GEMINI_DEFAULT_DIMENSIONS;

  if (dimensions > PGVECTOR_INDEXABLE_DIMENSIONS) {
    throw new Error(
      `EDFIRST_EMBEDDING_DIMENSIONS is ${dimensions}, above pgvector's indexable limit of ` +
      `${PGVECTOR_INDEXABLE_DIMENSIONS}. The column would work but could not carry an index, ` +
      'so every retrieval would become a sequential scan. Use 768 or 1536.',
    );
  }

  const ai = new GoogleGenAI({ apiKey: opts.apiKey });
  const origin: ProviderOrigin = { mode: 'connected', provider: 'gemini', model };
  const version = `${model}-${dimensions}`;

  return {
    recommendedSimilarityThreshold: opts.similarityThreshold ?? 0.82,

    async embed(texts: string[]) {
      if (texts.length === 0) return { vectors: [], version, origin };

      let response;
      try {
        response = await ai.models.embedContent({
          model,
          // Each input must be its own `Content`. Passing a plain array of
          // strings — which is what the SDK's own docstring example shows —
          // is read as ONE content with several parts and comes back as a
          // single averaged vector, measured: three strings returned one
          // embedding. The length check below turns that into an error rather
          // than letting one vector be attached to several chunks.
          contents: texts.map((text) => ({ parts: [{ text }] })),
          config: { outputDimensionality: dimensions },
        });
      } catch (error) {
        throw new Error(
          `Gemini embedding failed (model ${model}): ${(error as Error).message}`,
          { cause: error },
        );
      }

      const embeddings = response.embeddings ?? [];
      if (embeddings.length !== texts.length) {
        throw new Error(
          `Gemini returned ${embeddings.length} embeddings for ${texts.length} inputs. ` +
          'Indexing with a misaligned batch would attach vectors to the wrong chunks.',
        );
      }

      const vectors = embeddings.map((entry, i) => {
        const values = entry.values;
        if (!values || values.length !== dimensions) {
          throw new Error(
            `Gemini returned a ${values?.length ?? 0}-dimension vector for input ${i}, expected ${dimensions}.`,
          );
        }
        return values;
      });

      return { vectors, version, origin };
    },
  };
}
