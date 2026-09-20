/**
 * Deterministic embeddings.
 *
 * Demo mode must produce identical vectors on every machine, so this is a
 * hashed bag-of-features rather than a learned model: word unigrams, bigrams
 * and character trigrams projected into a fixed-width space. Cosine similarity
 * over it behaves like a smoothed lexical overlap, which is enough to drive
 * retrieval and confusion clustering convincingly — and it is honest, because
 * nothing here is presented as a learned representation.
 */
import type { EmbeddingProvider, ProviderOrigin } from '@edfirst/core';
import { retrievalConfig } from '@edfirst/core';

const DIM = retrievalConfig.embeddingDimensions;
export const DEMO_EMBEDDING_VERSION = `demo-hash-v1-${DIM}`;

const STOP = new Set([
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'is', 'are', 'was', 'were', 'be', 'been',
  'for', 'on', 'with', 'as', 'by', 'that', 'this', 'it', 'at', 'from', 'but', 'not', 'what',
  'which', 'how', 'why', 'do', 'does', 'did', 'can', 'you', 'i', 'me', 'my', 'we', 'they',
]);

function hash(str: string, salt: number): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % DIM;
}

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((t) => t.length > 1);
}

export function embedText(text: string): number[] {
  const vec = new Array<number>(DIM).fill(0);
  const tokens = tokenize(text);
  const content = tokens.filter((t) => !STOP.has(t));

  const counts = new Map<string, number>();
  for (const t of content) counts.set(t, (counts.get(t) ?? 0) + 1);

  for (const [term, tf] of counts) {
    const weight = 1 + Math.log(tf);
    vec[hash(term, 1)] += weight;
    // Character trigrams give partial credit for morphological variants
    // ("deviation" / "deviations") that an exact token match would miss.
    const padded = `#${term}#`;
    for (let i = 0; i < padded.length - 2; i++) {
      vec[hash(padded.slice(i, i + 3), 2)] += weight * 0.25;
    }
  }

  for (let i = 0; i < content.length - 1; i++) {
    vec[hash(`${content[i]}_${content[i + 1]}`, 3)] += 0.6;
  }

  const mag = Math.sqrt(vec.reduce((s, x) => s + x * x, 0));
  return mag === 0 ? vec : vec.map((x) => x / mag);
}

export function createDemoEmbeddingProvider(): EmbeddingProvider {
  const origin: ProviderOrigin = { mode: 'demo', provider: 'demo-deterministic', model: DEMO_EMBEDDING_VERSION };
  return {
    /**
     * Hashed bag-of-features similarities sit far lower than a learned model's.
     * Measured on this project's sample questions, rephrasings of one question
     * score 0.38 and above while unrelated questions stay at or below 0.28, so
     * the boundary goes between them.
     */
    recommendedSimilarityThreshold: 0.33,
    async embed(texts: string[]) {
      return { vectors: texts.map(embedText), version: DEMO_EMBEDDING_VERSION, origin };
    },
  };
}
