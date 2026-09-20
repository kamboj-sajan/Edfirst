/**
 * Retrieval for the source-grounded tutor.
 *
 * Access filters are applied to the candidate set *before* ranking, so a chunk
 * the student is not entitled to can never influence an answer — not even by
 * displacing a chunk that would otherwise have been retrieved.
 */
import { retrievalConfig } from '../config.js';
import type { Chunk, Citation } from '../types.js';
import { cosineSimilarity } from '../util/vector.js';

export interface RetrievalScope {
  userId: string;
  /** Courses the user may read. */
  courseIds: string[];
  /** Restrict to a single lecture when the student is in a lecture workspace. */
  lectureId?: string;
}

export interface ScoredChunk { chunk: Chunk; score: number }

export function applyAccessFilter(chunks: Chunk[], scope: RetrievalScope): Chunk[] {
  const allowedCourses = new Set(scope.courseIds);
  return chunks.filter((c) => {
    if (scope.lectureId && c.lectureId !== scope.lectureId) return false;
    if (c.accessScope === `user:${scope.userId}`) return true;
    if (c.accessScope.startsWith('user:')) return false;
    if (c.accessScope.startsWith('course:')) return allowedCourses.has(c.accessScope.slice('course:'.length));
    return false;
  });
}

/**
 * Lexical rerank over the vector shortlist. Term overlap rescues the cases
 * dense retrieval is weakest at — a question naming a specific row label or
 * axis title that the embedding smooths away.
 */
export function rerank(query: string, candidates: ScoredChunk[], topK: number): ScoredChunk[] {
  const terms = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const unique = [...new Set(terms)].filter((t) => t.length > 2);

  const scored = candidates.map(({ chunk, score }) => {
    const hay = chunk.content.toLowerCase();
    const overlap = unique.length
      ? unique.filter((t) => hay.includes(t)).length / unique.length
      : 0;
    // Structured evidence answers "which row is highest" style questions that
    // prose restatements of the same table cannot.
    const structuredBoost = chunk.sourceType === 'table' || chunk.sourceType === 'chart' ? 0.05 : 0;
    return { chunk, score: score * 0.75 + overlap * 0.25 + structuredBoost };
  });

  return scored.sort((a, b) => b.score - a.score).slice(0, topK);
}

export interface RetrieveOptions {
  queryEmbedding: number[];
  query: string;
  chunks: Chunk[];
  scope: RetrievalScope;
  topK?: number;
  minScore?: number;
}

export function retrieve(opts: RetrieveOptions): ScoredChunk[] {
  const permitted = applyAccessFilter(opts.chunks, opts.scope);
  const shortlist = permitted
    .map((chunk) => ({ chunk, score: cosineSimilarity(opts.queryEmbedding, chunk.embedding) }))
    .filter((c) => c.score >= (opts.minScore ?? retrievalConfig.minScore))
    .sort((a, b) => b.score - a.score)
    .slice(0, retrievalConfig.rerankTopK);

  return rerank(opts.query, shortlist, opts.topK ?? retrievalConfig.topK);
}

/** Trims evidence to the configured character budget on whole chunks. */
export function boundContext(scored: ScoredChunk[], maxChars = retrievalConfig.maxContextChars): ScoredChunk[] {
  const out: ScoredChunk[] = [];
  let used = 0;
  for (const s of scored) {
    const len = s.chunk.content.length;
    if (used + len > maxChars && out.length > 0) break;
    out.push(s);
    used += len;
  }
  return out;
}

export function toCitation(chunk: Chunk): Citation {
  return {
    chunkId: chunk.chunkId,
    lectureId: chunk.lectureId,
    sourceType: chunk.sourceType,
    page: chunk.page,
    timeStartSec: chunk.timeStartSec,
    timeEndSec: chunk.timeEndSec,
    snippet: chunk.content.slice(0, 240),
  };
}

/**
 * Drops any citation the model produced that does not correspond to a chunk
 * that was actually retrieved. The tutor cannot invent a reference, because a
 * reference is only ever emitted from this whitelist.
 */
export function validateCitations(claimed: string[], retrieved: ScoredChunk[]): Citation[] {
  const byId = new Map(retrieved.map((s) => [s.chunk.chunkId, s.chunk]));
  const seen = new Set<string>();
  const out: Citation[] = [];
  for (const id of claimed) {
    const chunk = byId.get(id);
    if (!chunk || seen.has(id)) continue;
    seen.add(id);
    out.push(toCitation(chunk));
  }
  return out;
}
