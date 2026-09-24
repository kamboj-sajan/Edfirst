/**
 * The tutor's search budget, as pure policy.
 *
 * The agentic tutor lets the model choose what to look for, which means the
 * loop needs a termination guarantee that does not depend on the model
 * cooperating. Everything that decides whether a step runs lives here, takes
 * data and returns data, and is tested without a model: the provider calls
 * tools, the guard that wraps them calls this, and a provider that ignores the
 * budget still cannot exceed it because the guard returns nothing once it is
 * spent.
 *
 * Two refusals matter. A step over budget is the hard stop. A duplicate is the
 * common one — a model that has not found what it wants very often re-issues
 * the identical query, which burns the budget without adding evidence, so the
 * repeat is refused and the remaining steps stay available for a different
 * question.
 */
import { retrievalConfig } from '../config.js';
import type { AgentStep, TutorToolName } from '../types.js';
import type { ScoredChunk } from './retrieval.js';
import { boundContext } from './retrieval.js';

export interface AgentBudget {
  /** Hard cap on tool calls that actually run. */
  maxSteps: number;
  /** Char ceiling across everything gathered, applied on whole chunks. */
  maxEvidenceChars: number;
}

export const defaultAgentBudget: AgentBudget = {
  maxSteps: retrievalConfig.agentMaxSteps,
  maxEvidenceChars: retrievalConfig.maxContextChars,
};

export interface AgentTrace {
  steps: AgentStep[];
  /** Every chunk any tool returned, deduplicated, best score kept. */
  gathered: ScoredChunk[];
}

export function emptyTrace(): AgentTrace {
  return { steps: [], gathered: [] };
}

/**
 * A stable identity for a call, so the same search twice is recognisable.
 *
 * Keys are sorted and values lowercased and whitespace-collapsed, because
 * "box plot" and "Box  Plot" are the same query and a model asking both in
 * succession is the exact repetition this is here to stop.
 */
export function toolCallKey(tool: TutorToolName, args: Record<string, unknown>): string {
  const normalised = Object.keys(args)
    .sort()
    .map((k) => {
      const v = args[k];
      const text = typeof v === 'string' ? v.toLowerCase().replace(/\s+/g, ' ').trim() : String(v);
      return `${k}=${text}`;
    })
    .join('&');
  return `${tool}?${normalised}`;
}

/** Steps that ran. A refused step costs nothing and is not counted. */
export function stepsUsed(trace: AgentTrace): number {
  return trace.steps.filter((s) => !s.skipped).length;
}

export type StepDecision =
  | { run: true }
  | { run: false; reason: NonNullable<AgentStep['skipped']> };

export function evaluateStep(
  trace: AgentTrace, tool: TutorToolName, args: Record<string, unknown>, budget: AgentBudget,
): StepDecision {
  if (stepsUsed(trace) >= budget.maxSteps) return { run: false, reason: 'budget-exhausted' };

  const key = toolCallKey(tool, args);
  const alreadyRan = trace.steps.some((s) => !s.skipped && toolCallKey(s.tool, s.args) === key);
  if (alreadyRan) return { run: false, reason: 'duplicate' };

  return { run: true };
}

export interface StepRecord {
  tool: TutorToolName;
  args: Record<string, unknown>;
  chunks: ScoredChunk[];
  durationMs: number;
  skipped?: NonNullable<AgentStep['skipped']>;
}

/**
 * Appends a step and merges what it found.
 *
 * A chunk returned by two different searches is one piece of evidence, kept at
 * its best score — otherwise the second search would push the model's context
 * budget down with a copy of something it already had.
 */
export function recordStep(trace: AgentTrace, record: StepRecord): AgentTrace {
  const step: AgentStep = {
    step: trace.steps.length + 1,
    tool: record.tool,
    args: record.args,
    returned: record.skipped ? 0 : record.chunks.length,
    chunkIds: record.skipped ? [] : record.chunks.map((c) => c.chunk.chunkId),
    durationMs: record.durationMs,
    ...(record.skipped ? { skipped: record.skipped } : {}),
  };

  if (record.skipped) return { steps: [...trace.steps, step], gathered: trace.gathered };

  const byId = new Map(trace.gathered.map((s) => [s.chunk.chunkId, s]));
  for (const found of record.chunks) {
    const existing = byId.get(found.chunk.chunkId);
    if (!existing || found.score > existing.score) byId.set(found.chunk.chunkId, found);
  }

  return {
    steps: [...trace.steps, step],
    gathered: [...byId.values()].sort((a, b) => b.score - a.score),
  };
}

/**
 * Everything gathered, ranked and trimmed to the budget.
 *
 * This is the set a citation is validated against, so a chunk that no tool
 * ever returned cannot be cited no matter which step the model claims found it.
 */
export function agentEvidence(trace: AgentTrace, maxChars?: number): ScoredChunk[] {
  return boundContext(trace.gathered, maxChars ?? defaultAgentBudget.maxEvidenceChars);
}
