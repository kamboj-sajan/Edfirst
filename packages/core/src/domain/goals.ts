/**
 * Learning commitments.
 *
 * Trust model, stated plainly because it matters: the contract escrows funds
 * and enforces who may settle; the application decides whether the learning
 * outcome was met. The contract cannot verify learning, and the server cannot
 * move funds except through an authorised settlement call.
 */
import { chainConfig, appConfig } from '../config.js';
import type {
  Attempt, Goal, GoalTerms, Lecture, LectureProgress, ProctoringSession,
  SettlementOutcome,
} from '../types.js';
import { goalTermsHash } from '../util/hash.js';
import { evaluateCompletion } from './completion.js';

export interface BuildTermsInput {
  type: GoalTerms['type'];
  courseId: string;
  lectureIds: string[];
  quizIds: string[];
  quizVersions: Record<string, number>;
  deadline: string;
  minScorePct?: number;
  maxQualifyingAttempts?: number;
  proctoringRequired: boolean;
}

export function buildTerms(input: BuildTermsInput): GoalTerms {
  return {
    type: input.type,
    courseId: input.courseId,
    lectureIds: [...input.lectureIds].sort(),
    quizIds: [...input.quizIds].sort(),
    minScorePct: input.minScorePct,
    maxQualifyingAttempts: input.maxQualifyingAttempts ?? 3,
    deadline: input.deadline,
    quizVersions: Object.fromEntries(Object.entries(input.quizVersions).sort(([a], [b]) => (a < b ? -1 : 1))),
    proctoringRequired: input.proctoringRequired,
    scoringRulesVersion: appConfig.scoringRulesVersion,
    forfeitDestination: chainConfig.forfeitDestination || 'contract_treasury',
    refundBps: chainConfig.missedRefundBps,
  };
}

export const termsHashFor = goalTermsHash;

export interface SettlementInput {
  goal: Goal;
  lectures: Map<string, Lecture>;
  progress: Map<string, LectureProgress>;
  /** Qualifying attempts only; the caller filters practice attempts out. */
  attempts: Attempt[];
  proctoringSessions: Map<string, ProctoringSession>;
  now?: Date;
}

export interface SettlementEvaluation {
  outcome: SettlementOutcome;
  /** Settlement must wait: a flagged attempt has not been reviewed yet. The
   *  stake is neither released nor forfeited in the meantime. */
  blockedBy?: 'pending_proctoring_review';
  payoutBps: number;
  evidence: Record<string, unknown>;
  reasons: string[];
}

const BPS = 10_000;

/**
 * Decides what should happen to a stake. Pure: it reads recorded evidence and
 * returns a verdict. Nothing here touches the chain.
 */
export function evaluateSettlement(input: SettlementInput): SettlementEvaluation {
  const now = input.now ?? new Date();
  const terms = input.goal.terms;
  const reasons: string[] = [];
  const pastDeadline = now.toISOString() > terms.deadline;

  // Only attempts that are qualifying, on a frozen quiz version, within the
  // permitted count, and submitted before the deadline may count.
  const relevant = input.attempts
    .filter((a) => a.mode === 'qualifying')
    .filter((a) => a.goalId === input.goal.goalId || terms.quizIds.includes(a.quizId))
    .filter((a) => !!a.submittedAt && a.submittedAt <= terms.deadline)
    .filter((a) => terms.quizVersions[a.quizId] === undefined || terms.quizVersions[a.quizId] === a.quizVersion)
    .filter((a) => a.scoringRulesVersion === terms.scoringRulesVersion)
    .sort((a, b) => (a.submittedAt! < b.submittedAt! ? -1 : 1));

  const byQuiz = new Map<string, Attempt[]>();
  for (const a of relevant) {
    const list = byQuiz.get(a.quizId) ?? [];
    if (list.length < terms.maxQualifyingAttempts) list.push(a);
    byQuiz.set(a.quizId, list);
  }
  const counted = [...byQuiz.values()].flat();

  // A flagged attempt that nobody has reviewed yet blocks settlement outright.
  if (terms.proctoringRequired) {
    const unreviewed = counted.filter((a) => {
      if (!a.flagged) return false;
      const session = a.proctoringSessionId ? input.proctoringSessions.get(a.proctoringSessionId) : undefined;
      return !session?.reviewedAt;
    });
    if (unreviewed.length > 0) {
      return {
        outcome: 'void',
        blockedBy: 'pending_proctoring_review',
        payoutBps: 0,
        reasons: [`${unreviewed.length} attempt(s) flagged for integrity review are awaiting an instructor decision.`],
        evidence: { pendingReviewAttemptIds: unreviewed.map((a) => a.attemptId) },
      };
    }
    // A reviewed attempt marked as a concern does not count toward the goal.
    for (const [quizId, list] of byQuiz) {
      byQuiz.set(quizId, list.filter((a) => {
        const s = a.proctoringSessionId ? input.proctoringSessions.get(a.proctoringSessionId) : undefined;
        return s?.reviewOutcome !== 'concern';
      }));
    }
  }

  const bestByQuiz = new Map<string, number>();
  for (const [quizId, list] of byQuiz) {
    const best = list.reduce((m, a) => Math.max(m, ((a.score ?? 0) / (a.maxScore || 1)) * 100), 0);
    bestByQuiz.set(quizId, Math.round(best * 10) / 10);
  }

  let satisfied = 0;
  const required = terms.type === 'min_quiz_score' ? terms.quizIds.length : terms.lectureIds.length;

  if (terms.type === 'min_quiz_score') {
    const min = terms.minScorePct ?? 0;
    for (const quizId of terms.quizIds) {
      const best = bestByQuiz.get(quizId) ?? 0;
      if (best >= min) satisfied += 1;
      else reasons.push(`Quiz ${quizId}: best qualifying score ${best}% is below the required ${min}%.`);
    }
  } else {
    for (const lectureId of terms.lectureIds) {
      const lecture = input.lectures.get(lectureId);
      if (!lecture) { reasons.push(`Lecture ${lectureId} is no longer available.`); continue; }
      const result = evaluateCompletion({
        lecture,
        progress: input.progress.get(lectureId),
        qualifyingAttempts: counted.filter((a) => a.lectureId === lectureId),
      });
      if (result.complete) satisfied += 1;
      else reasons.push(`Lecture "${lecture.title}": ${result.missing.join('; ')}.`);
    }
  }

  const evidence = {
    required,
    satisfied,
    bestScoresByQuiz: Object.fromEntries(bestByQuiz),
    countedAttemptIds: [...byQuiz.values()].flat().map((a) => a.attemptId),
    deadline: terms.deadline,
    evaluatedAt: now.toISOString(),
  };

  if (required > 0 && satisfied >= required) {
    return { outcome: 'achieved', payoutBps: BPS, evidence, reasons: [] };
  }
  if (!pastDeadline) {
    return {
      outcome: 'void',
      payoutBps: 0,
      evidence,
      reasons: ['The deadline has not passed yet, so this goal cannot be settled.', ...reasons],
    };
  }
  if (terms.refundBps > 0 && satisfied > 0) {
    // Partial refund terms are fixed at staking time and shown before staking.
    const proportional = Math.floor((satisfied / required) * terms.refundBps);
    return { outcome: 'partial', payoutBps: Math.min(BPS, proportional), evidence, reasons };
  }
  return { outcome: 'missed', payoutBps: terms.refundBps, evidence, reasons };
}

export function goalProgressPct(evaluation: SettlementEvaluation): number {
  const required = Number(evaluation.evidence.required ?? 0);
  const satisfied = Number(evaluation.evidence.satisfied ?? 0);
  return required === 0 ? 0 : Math.round((satisfied / required) * 100);
}
