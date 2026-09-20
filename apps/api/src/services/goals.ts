/**
 * Learning commitments.
 *
 * The trust boundary: the contract escrows funds and enforces who may settle;
 * this service decides whether the learning outcome was met, from records the
 * server wrote. A client never supplies an outcome, and settlement is claimed
 * under an idempotency key so a replayed request cannot settle twice.
 */
import type {
  Attempt, ChainTransaction, Goal, GoalTerms, Lecture, LectureProgress,
  Principal, ProctoringSession, UserProfile,
} from '@edfirst/core';
import {
  buildTerms, chainConfig, evaluateSettlement, goalProgressPct, goalTermsHash, newId,
  type SettlementEvaluation,
} from '@edfirst/core';
import { badRequest, conflict, forbidden, notFound, unavailable } from '../middleware.js';
import { logger } from '../logger.js';
import { repositories } from '../repos/index.js';
import { providers } from './providers.js';
import { effectivePolicy } from './proctoring.js';
import { grant } from './gamification.js';
import { notify } from './notifications.js';

export interface CreateGoalInput {
  principal: Principal;
  profile: UserProfile;
  courseId: string;
  type: GoalTerms['type'];
  lectureIds: string[];
  minScorePct?: number;
  deadline: string;
  stakeAmount: string;
  walletAddress: string;
  maxQualifyingAttempts: number;
}

/**
 * Prepares a commitment.
 *
 * The terms — including the exact quiz versions — are frozen here and hashed.
 * Regenerating a quiz afterwards therefore cannot move the goalposts, and any
 * change to the terms produces a different hash than the one on chain.
 */
export async function prepareGoal(input: CreateGoalInput): Promise<Goal> {
  const repos = repositories();
  const course = await repos.getCourse(input.courseId);
  if (!course) throw notFound('That course does not exist.');

  if (input.profile.walletAddress?.toLowerCase() !== input.walletAddress.toLowerCase() || !input.profile.walletVerifiedAt) {
    throw forbidden('Link and verify this wallet on your profile before staking with it.');
  }

  const deadline = new Date(input.deadline);
  if (Number.isNaN(deadline.getTime()) || deadline.getTime() <= Date.now()) {
    throw badRequest('Choose a deadline in the future.');
  }

  const stake = BigInt(input.stakeAmount);
  if (stake < BigInt(chainConfig.minStakeWei)) throw badRequest('That stake is below the minimum.');
  if (stake > BigInt(chainConfig.maxStakeWei)) throw badRequest('That stake is above the maximum.');

  const lectures = await Promise.all(input.lectureIds.map((id) => repos.getLecture(id)));
  const resolved = lectures.filter((l): l is Lecture => !!l);
  if (resolved.length !== input.lectureIds.length) throw badRequest('One of those lectures no longer exists.');
  if (resolved.some((l) => l.courseId !== input.courseId)) throw badRequest('Every lecture must belong to the chosen course.');
  if (resolved.some((l) => l.status !== 'ready' && l.status !== 'partially_ready')) {
    throw badRequest('Every lecture must have finished processing before it can be staked on.');
  }

  const quizzes = await Promise.all(resolved.map((l) => repos.latestQuiz(l.lectureId)));
  const quizVersions: Record<string, number> = {};
  const quizIds: string[] = [];
  for (const quiz of quizzes) {
    if (!quiz) throw badRequest('Every lecture needs a generated quiz before it can be staked on.');
    quizIds.push(quiz.quizId);
    quizVersions[quiz.quizId] = quiz.version;
  }

  const policy = await effectivePolicy(course.proctoringPolicy);
  const terms = buildTerms({
    type: input.type,
    courseId: input.courseId,
    lectureIds: input.lectureIds,
    quizIds,
    quizVersions,
    deadline: deadline.toISOString(),
    minScorePct: input.minScorePct,
    maxQualifyingAttempts: input.maxQualifyingAttempts,
    // Disclosed before staking, and part of the hashed terms.
    proctoringRequired: policy === 'required',
  });

  const goal: Goal = {
    goalId: newId('goal'),
    userId: input.principal.userId,
    courseId: input.courseId,
    walletAddress: input.walletAddress.toLowerCase(),
    terms,
    termsHash: goalTermsHash(terms),
    stake: {
      token: chainConfig.stakeTokenAddress || 'native',
      amount: input.stakeAmount,
      symbol: chainConfig.stakeTokenSymbol,
      decimals: chainConfig.stakeTokenDecimals,
    },
    chainStatus: 'draft',
    chainId: chainConfig.chainId,
    contractAddress: chainConfig.contractAddress || undefined,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await repos.saveGoal(goal);
  return goal;
}

/**
 * In demo mode the commitment is simulated end to end and clearly labelled.
 * In connected mode the student's own wallet submits the transaction and this
 * only records the hash the client reports, then verifies it on chain.
 */
export async function submitGoal(goal: Goal): Promise<Goal> {
  const p = providers();
  if (p.mode !== 'demo' || !p.chain.simulateCreate) {
    return { ...goal, chainStatus: 'awaiting_approval', updatedAt: new Date().toISOString() };
  }

  const result = await p.chain.simulateCreate({
    terms: goal.terms, termsHash: goal.termsHash, amount: goal.stake.amount, wallet: goal.walletAddress,
  });

  const next: Goal = {
    ...goal,
    chainStatus: 'submitted',
    onChainGoalId: result.onChainGoalId,
    createTxHash: result.txHash,
    updatedAt: new Date().toISOString(),
  };
  await repositories().saveGoal(next);
  await recordTx({
    txHash: result.txHash, goalId: goal.goalId, kind: 'create',
    status: 'pending', chainId: goal.chainId, simulated: result.simulated,
    createdAt: new Date().toISOString(),
  });
  return next;
}

export async function recordTx(tx: ChainTransaction): Promise<void> {
  await repositories().saveChainTx(tx);
}

/** Polls the chain and advances the goal when the transaction confirms. */
export async function refreshGoalChainState(goal: Goal): Promise<Goal> {
  const p = providers();
  if (!goal.createTxHash || goal.chainStatus === 'settled') return goal;

  const status = await p.chain.getTransaction(goal.createTxHash);
  if (status.status === 'pending') return goal;

  const repos = repositories();
  const next: Goal = {
    ...goal,
    chainStatus: status.status === 'confirmed' ? 'active' : 'failed',
    updatedAt: new Date().toISOString(),
  };
  if (next.chainStatus !== goal.chainStatus) {
    await repos.saveGoal(next);
    const existing = (await repos.listChainTx(goal.goalId)).find((t) => t.txHash === goal.createTxHash);
    if (existing) {
      await repos.saveChainTx({
        ...existing,
        status: status.status,
        blockNumber: status.blockNumber,
        confirmedAt: new Date().toISOString(),
      });
    }
  }
  return next;
}

export async function evaluateGoal(goal: Goal): Promise<SettlementEvaluation> {
  const repos = repositories();
  const lectures = new Map<string, Lecture>();
  const progress = new Map<string, LectureProgress>();

  for (const lectureId of goal.terms.lectureIds) {
    const lecture = await repos.getLecture(lectureId);
    if (lecture) lectures.set(lectureId, lecture);
    const p = await repos.getProgress(goal.userId, lectureId);
    if (p) progress.set(lectureId, p);
  }

  const attempts: Attempt[] = (await repos.listAttemptsByUser(goal.userId))
    .filter((a) => goal.terms.lectureIds.includes(a.lectureId) || goal.terms.quizIds.includes(a.quizId));

  const sessions = new Map<string, ProctoringSession>();
  for (const attempt of attempts) {
    if (!attempt.proctoringSessionId) continue;
    const session = await repos.getProctoring(attempt.proctoringSessionId);
    if (session) sessions.set(session.sessionId, session);
  }

  return evaluateSettlement({ goal, lectures, progress, attempts, proctoringSessions: sessions });
}

export async function goalView(goal: Goal): Promise<Goal & { evaluation: SettlementEvaluation; progressPct: number }> {
  const evaluation = await evaluateGoal(goal);
  return { ...goal, evaluation, progressPct: goalProgressPct(evaluation) };
}

/**
 * Settles a commitment.
 *
 * Guards, in order: the request must be a first claim on its idempotency key;
 * the goal must be active; a flagged-but-unreviewed attempt blocks settlement
 * entirely; and the terms hash must still match what is recorded on chain.
 */
export async function settleGoal(
  principal: Principal, goal: Goal, idempotencyKey: string,
): Promise<{ goal: Goal; evaluation: SettlementEvaluation; txHash?: string; simulated?: boolean }> {
  const repos = repositories();
  if (goal.userId !== principal.userId && principal.role !== 'admin') {
    throw forbidden('Only the learner who made this commitment can settle it.');
  }
  if (goal.chainStatus === 'settled') throw conflict('This commitment has already been settled.');
  if (goal.chainStatus !== 'active' && goal.chainStatus !== 'submitted') {
    throw badRequest('This commitment is not active on chain yet.');
  }

  const claimed = await repos.claimSettlement(goal.goalId, idempotencyKey);
  if (!claimed) throw conflict('That settlement request has already been processed.');

  const evaluation = await evaluateGoal(goal);

  if (evaluation.blockedBy === 'pending_proctoring_review') {
    const next: Goal = {
      ...goal,
      chainStatus: 'active',
      settlement: {
        outcome: 'void',
        evaluatedAt: new Date().toISOString(),
        evidence: evaluation.evidence,
        blockedBy: 'pending_proctoring_review',
      },
      updatedAt: new Date().toISOString(),
    };
    await repos.saveGoal(next);
    // Neither released nor forfeited: the stake waits for a human decision.
    throw unavailable(
      'This commitment includes an attempt flagged for integrity review. Settlement waits until an instructor has reviewed it — your stake is untouched in the meantime.',
      { reasons: evaluation.reasons },
    );
  }

  if (evaluation.outcome === 'void') {
    throw badRequest(evaluation.reasons[0] ?? 'This commitment cannot be settled yet.', { reasons: evaluation.reasons });
  }

  const p = providers();
  if (!goal.onChainGoalId) throw badRequest('This commitment has no on-chain record to settle.');

  const onChain = await p.chain.readGoal(goal.onChainGoalId);
  if (!onChain.exists) throw badRequest('No matching commitment was found on chain.');
  if (onChain.settled) throw conflict('This commitment has already been settled on chain.');
  if (onChain.termsHash.toLowerCase() !== goal.termsHash.toLowerCase()) {
    throw conflict('The recorded terms do not match the commitment on chain. Settlement has been stopped.');
  }

  const settled = await p.chain.settle({
    onChainGoalId: goal.onChainGoalId,
    payoutBps: evaluation.payoutBps,
    outcome: evaluation.outcome,
    termsHash: goal.termsHash,
  });

  const next: Goal = {
    ...goal,
    chainStatus: 'settled',
    settleTxHash: settled.txHash,
    settlement: {
      outcome: evaluation.outcome,
      evaluatedAt: new Date().toISOString(),
      evidence: evaluation.evidence,
      payoutBps: evaluation.payoutBps,
    },
    updatedAt: new Date().toISOString(),
  };
  await repos.saveGoal(next);
  await recordTx({
    txHash: settled.txHash, goalId: goal.goalId, kind: 'settle', status: 'pending',
    chainId: goal.chainId, simulated: settled.simulated, createdAt: new Date().toISOString(),
  });

  const profile = await repos.getUser(goal.userId);
  if (profile) {
    await grant(profile, 'first_goal_settled', 'First commitment settled', 'You settled a learning commitment.');
  }
  await notify(goal.userId, {
    kind: 'goal_deadline',
    title: evaluation.outcome === 'achieved' ? 'Commitment achieved' : 'Commitment settled',
    body: evaluation.outcome === 'achieved'
      ? 'Your stake is being returned in full.'
      : `Outcome: ${evaluation.outcome}. ${evaluation.reasons[0] ?? ''}`.trim(),
    href: `/goals/${goal.goalId}`,
  });

  logger.info('goal settled', {
    goalId: goal.goalId, outcome: evaluation.outcome, payoutBps: evaluation.payoutBps, simulated: settled.simulated,
  });

  return { goal: next, evaluation, txHash: settled.txHash, simulated: settled.simulated };
}
