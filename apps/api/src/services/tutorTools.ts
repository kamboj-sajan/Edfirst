/**
 * The tutor's tools, and the guard that bounds them.
 *
 * Two things are enforced here rather than trusted to the model or to whatever
 * provider is driving it.
 *
 * **Entitlements.** Each tool is bound to one caller's scope when it is built
 * and runs `applyAccessFilter` over its own candidate set before ranking or
 * returning anything. No tool takes a user id as an argument, so the model
 * chooses what to look for and cannot widen what it may see. Retrieval used to
 * be a single call the route made, where enforcing access once was enough; a
 * model that issues its own queries turns that single check into a hole unless
 * the filter moves inside the tools.
 *
 * **The budget.** The guard counts steps, refuses repeats and records the
 * trace. A provider only ever receives the guarded toolkit, so one that ignores
 * the step limit still cannot exceed it — the calls simply return nothing. For
 * the same reason the trace is built here and not returned by the provider: a
 * provider cannot report a search it did not run.
 */
import type {
  AgentBudget, AgentTrace, Chunk, Principal, ScoredChunk, TutorToolResult, TutorToolkit,
} from '@edfirst/core';
import {
  applyAccessFilter, defaultAgentBudget, emptyTrace, evaluateStep, recordStep,
  retrievalConfig, retrieve,
} from '@edfirst/core';
import { repositories } from '../repos/index.js';
import { providers } from './providers.js';
import { readableCourses } from './access.js';

export interface ToolkitScope {
  principal: Principal;
  courseIds: string[];
  /** Restricts every tool to one lecture when the student is in its workspace. */
  lectureId?: string;
}

/** Strips the embedding and the access scope: the model sees neither. */
export function asEvidence(scored: ScoredChunk[]): TutorToolResult['evidence'] {
  return scored.map((s) => ({
    chunkId: s.chunk.chunkId,
    lectureId: s.chunk.lectureId,
    content: s.chunk.content,
    sourceType: s.chunk.sourceType,
    ...(s.chunk.page !== undefined ? { page: s.chunk.page } : {}),
    ...(s.chunk.timeStartSec !== undefined ? { timeStartSec: s.chunk.timeStartSec } : {}),
  }));
}

/**
 * Every chunk the caller may read, across the lectures in scope.
 *
 * Loaded once per question and shared by all three tools. A fresh read per
 * tool call would multiply the store round trips by the step budget for a
 * corpus that cannot change mid-question.
 */
async function candidateChunks(scope: ToolkitScope): Promise<Chunk[]> {
  const repos = repositories();
  if (scope.lectureId) return repos.listChunks(scope.lectureId);

  const perCourse = await Promise.all(scope.courseIds.map(async (courseId) => {
    const lectures = await repos.listLectures(courseId);
    const perLecture = await Promise.all(lectures.map((l) => repos.listChunks(l.lectureId)));
    return perLecture.flat();
  }));
  return perCourse.flat();
}

export interface BoundToolkit {
  toolkit: TutorToolkit;
  /** The seed retrieval, so the first answer costs no extra round trip. */
  seed: ScoredChunk[];
  trace(): AgentTrace;
}

/**
 * Builds the toolkit for one question.
 *
 * `seed` is an ordinary retrieval, recorded as step one, so the trace explains
 * the whole search and not just the parts the model asked for.
 */
export async function buildToolkit(input: {
  scope: ToolkitScope;
  question: string;
  questionEmbedding: number[];
  budget?: AgentBudget;
}): Promise<BoundToolkit> {
  const budget = input.budget ?? defaultAgentBudget;
  const chunks = await candidateChunks(input.scope);
  const retrievalScope = {
    userId: input.scope.principal.userId,
    courseIds: input.scope.courseIds,
    ...(input.scope.lectureId ? { lectureId: input.scope.lectureId } : {}),
  };

  // Every tool ranks within this set, which is the filtered one. A tool cannot
  // reach `chunks` directly.
  const permitted = applyAccessFilter(chunks, retrievalScope);

  const seed = retrieve({
    queryEmbedding: input.questionEmbedding,
    query: input.question,
    chunks,
    scope: retrievalScope,
    topK: retrievalConfig.topK,
  });

  let trace = recordStep(emptyTrace(), {
    tool: 'search_chunks',
    args: { query: input.question },
    chunks: seed,
    durationMs: 0,
  });

  /** Runs a tool under the budget, recording whatever happens. */
  async function guarded(
    tool: Parameters<typeof evaluateStep>[1],
    args: Record<string, unknown>,
    run: () => Promise<ScoredChunk[]>,
    invalid?: string,
  ): Promise<TutorToolResult> {
    if (invalid) {
      trace = recordStep(trace, { tool, args, chunks: [], durationMs: 0, skipped: 'invalid-arguments' });
      return { evidence: [], note: invalid };
    }

    const decision = evaluateStep(trace, tool, args, budget);
    if (!decision.run) {
      trace = recordStep(trace, { tool, args, chunks: [], durationMs: 0, skipped: decision.reason });
      return {
        evidence: [],
        note: decision.reason === 'duplicate'
          ? 'You have already run this exact search. Try different terms, or answer with what you have.'
          : 'No further searches are available. Answer from the evidence you have, or say the material does not cover it.',
      };
    }

    const started = Date.now();
    const found = await run();
    trace = recordStep(trace, { tool, args, chunks: found, durationMs: Date.now() - started });
    return {
      evidence: asEvidence(found),
      ...(found.length ? {} : { note: 'Nothing in the material matched.' }),
    };
  }

  const toolkit: TutorToolkit = {
    async search({ query, limit }) {
      const text = (query ?? '').trim();
      return guarded(
        'search_chunks',
        { query: text },
        async () => {
          const { vectors } = await providers().embeddings.embed([text]);
          return retrieve({
            queryEmbedding: vectors[0] ?? [],
            query: text,
            // The unfiltered set, because `retrieve` filters before it ranks.
            chunks,
            scope: retrievalScope,
            topK: Math.min(Math.max(limit ?? retrievalConfig.topK, 1), retrievalConfig.topK),
          });
        },
        text.length < 2 ? 'A search needs a query of at least two characters.' : undefined,
      );
    },

    async page({ lectureId, page }) {
      return guarded(
        'fetch_page',
        { lectureId, page },
        // Filtered set only: a lecture the caller may not read has no chunks here.
        async () => permitted
          .filter((c) => c.lectureId === lectureId && c.page === page)
          .map((chunk) => ({ chunk, score: 1 })),
        Number.isInteger(page) && page > 0 && lectureId
          ? undefined
          : 'fetch_page needs a lecture id and a positive page number.',
      );
    },

    async transcript({ lectureId, startSec, endSec }) {
      return guarded(
        'fetch_transcript',
        { lectureId, startSec, endSec },
        async () => {
          const within = permitted.filter((c) => (
            c.lectureId === lectureId
            && c.timeStartSec !== undefined
            && c.timeStartSec >= startSec
            && c.timeStartSec <= endSec
          ));
          // Ordered by time: a transcript span read out of order is not a span.
          return within
            .sort((a, b) => (a.timeStartSec ?? 0) - (b.timeStartSec ?? 0))
            .map((chunk) => ({ chunk, score: 1 }));
        },
        Number.isFinite(startSec) && Number.isFinite(endSec) && endSec >= startSec && lectureId
          ? undefined
          : 'fetch_transcript needs a lecture id and a start second no later than the end second.',
      );
    },
  };

  return { toolkit, seed, trace: () => trace };
}

/** Resolves the courses a principal may read, for callers building a scope. */
export async function toolkitScope(
  principal: Principal, lectureId?: string,
): Promise<ToolkitScope> {
  return {
    principal,
    courseIds: await readableCourses(principal),
    ...(lectureId ? { lectureId } : {}),
  };
}
