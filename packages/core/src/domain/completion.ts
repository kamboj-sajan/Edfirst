/**
 * What "lecture completed" means.
 *
 * This is the definition the staking contract's settlement ultimately depends
 * on, so it is deliberately narrow and evidence-based: opening a page never
 * counts. Completion requires demonstrated coverage of the material *and* a
 * qualifying quiz result.
 */
import { completionRules } from '../config.js';
import type { Attempt, CompletionEvidence, Lecture, LectureProgress } from '../types.js';

export interface CompletionInput {
  lecture: Lecture;
  progress: LectureProgress | undefined;
  /** Qualifying (non-practice) attempts for this lecture's quiz. */
  qualifyingAttempts: Attempt[];
}

export interface CompletionResult {
  complete: boolean;
  coveragePct: number;
  bestScorePct?: number;
  evidence?: CompletionEvidence;
  missing: string[];
}

export function coverageFor(lecture: Lecture, progress: LectureProgress | undefined): number {
  if (!progress) return 0;
  if (lecture.sourceType === 'video') {
    const total = lecture.durationSec ?? 0;
    if (total <= 0) return 0;
    return Math.min(1, progress.watchedSec / total);
  }
  const pages = lecture.pageCount ?? 0;
  if (pages <= 0) return 0;
  const distinct = new Set(progress.pagesViewed ?? []).size;
  return Math.min(1, distinct / pages);
}

export function evaluateCompletion(input: CompletionInput): CompletionResult {
  const { lecture, progress, qualifyingAttempts } = input;
  const coverage = coverageFor(lecture, progress);
  const requiredCoverage = lecture.sourceType === 'video'
    ? completionRules.videoCoverage
    : completionRules.pdfCoverage;

  const graded = qualifyingAttempts.filter((a) => a.submittedAt && a.maxScore);
  const best = graded.reduce<{ pct: number; attemptId?: string }>((acc, a) => {
    const pct = ((a.score ?? 0) / (a.maxScore || 1)) * 100;
    return pct > acc.pct ? { pct, attemptId: a.attemptId } : acc;
  }, { pct: 0 });

  const missing: string[] = [];
  const coverageOk = lecture.sourceType === 'text' ? true : coverage >= requiredCoverage;
  if (!coverageOk) {
    missing.push(lecture.sourceType === 'video'
      ? `watch at least ${Math.round(requiredCoverage * 100)}% of the video`
      : `view at least ${Math.round(requiredCoverage * 100)}% of the pages`);
  }
  const quizOk = best.pct >= completionRules.quizScorePct;
  if (!quizOk) missing.push(`score at least ${completionRules.quizScorePct}% on a qualifying quiz attempt`);

  const complete = coverageOk && quizOk;
  return {
    complete,
    coveragePct: Math.round(coverage * 1000) / 10,
    bestScorePct: graded.length ? Math.round(best.pct * 10) / 10 : undefined,
    missing,
    evidence: complete
      ? {
          rule: lecture.sourceType === 'video'
            ? `video_coverage>=${requiredCoverage} && quiz>=${completionRules.quizScorePct}%`
            : lecture.sourceType === 'pdf'
              ? `page_coverage>=${requiredCoverage} && quiz>=${completionRules.quizScorePct}%`
              : `quiz>=${completionRules.quizScorePct}%`,
          coveragePct: Math.round(coverage * 1000) / 10,
          quizScorePct: Math.round(best.pct * 10) / 10,
          attemptId: best.attemptId,
          recordedAt: new Date().toISOString(),
        }
      : undefined,
  };
}
