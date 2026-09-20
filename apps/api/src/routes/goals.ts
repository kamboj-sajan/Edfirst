/**
 * Learning commitments and settlement.
 */
import { Router } from 'express';
import {
  chainConfig, createGoalSchema, recordGoalTxSchema, settleGoalSchema,
} from '@edfirst/core';
import {
  badRequest, body, handler, notFound, param, rateLimit, requireAuth, validate,
} from '../middleware.js';
import { repositories } from '../repos/index.js';
import { providers } from '../services/providers.js';
import { requireCourseRead } from '../services/access.js';
import {
  evaluateGoal, goalView, prepareGoal, recordTx, refreshGoalChainState, settleGoal, submitGoal,
} from '../services/goals.js';
import { effectivePolicy } from '../services/proctoring.js';

export function goalRoutes(): Router {
  const router = Router();
  const repos = repositories();

  /** Everything a student must be shown *before* they stake. */
  router.get('/preview', requireAuth, handler(async (req, res) => {
    const courseId = String(req.query.courseId ?? '');
    if (!courseId) throw badRequest('Choose a course first.');
    const { course } = await requireCourseRead(req.principal!, courseId);
    const lectures = await repos.listLectures(courseId);
    const policy = await effectivePolicy(course.proctoringPolicy);

    res.json({
      course,
      lectures: lectures
        .filter((l) => l.status === 'ready' || l.status === 'partially_ready')
        .map((l) => ({ lectureId: l.lectureId, title: l.title, sourceType: l.sourceType })),
      terms: {
        // Fixed and visible before staking, per the settlement rules.
        proctoringRequired: policy === 'required',
        proctoringPolicy: policy,
        missedRefundBps: chainConfig.missedRefundBps,
        forfeitDestination: chainConfig.forfeitDestination || 'the contract treasury',
        minStakeWei: chainConfig.minStakeWei,
        maxStakeWei: chainConfig.maxStakeWei,
        stakeTokenSymbol: chainConfig.stakeTokenSymbol,
        stakeTokenDecimals: chainConfig.stakeTokenDecimals,
        chainId: chainConfig.chainId,
        contractAddress: chainConfig.contractAddress,
        trustModel: 'The contract holds your stake and decides who may settle. EdFirst verifies whether you met the goal from its own records, then submits that result.',
      },
    });
  }));

  router.get('/', requireAuth, handler(async (req, res) => {
    const goals = await repos.listGoals(req.principal!.userId);
    const refreshed = await Promise.all(goals.map(async (g) => goalView(await refreshGoalChainState(g))));
    res.json({ goals: refreshed });
  }));

  router.post('/', requireAuth, rateLimit('default'), validate(createGoalSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof createGoalSchema>>(req);
    const profile = await repos.getUser(req.principal!.userId);
    if (!profile) throw notFound('Your profile could not be loaded.');
    if (input.type === 'min_quiz_score' && !input.minScorePct) {
      throw badRequest('Set the minimum score this goal requires.');
    }

    const prepared = await prepareGoal({
      principal: req.principal!,
      profile,
      courseId: input.courseId,
      type: input.type,
      lectureIds: input.lectureIds,
      minScorePct: input.minScorePct,
      deadline: input.deadline,
      stakeAmount: input.stakeAmount,
      walletAddress: input.walletAddress,
      maxQualifyingAttempts: input.maxQualifyingAttempts,
    });

    const goal = await submitGoal(prepared);
    res.status(201).json({
      goal,
      // In connected mode the student's wallet submits this call itself.
      transaction: providers().mode === 'demo' ? undefined : {
        chainId: chainConfig.chainId,
        contractAddress: chainConfig.contractAddress,
        functionName: 'createCommitment',
        args: {
          termsHash: goal.termsHash,
          deadline: Math.floor(new Date(goal.terms.deadline).getTime() / 1000),
          token: chainConfig.stakeTokenAddress || '0x0000000000000000000000000000000000000000',
          amount: goal.stake.amount,
        },
        value: chainConfig.stakeTokenAddress ? '0' : goal.stake.amount,
      },
      simulated: providers().mode === 'demo',
    });
  }));

  router.get('/:goalId', requireAuth, handler(async (req, res) => {
    const goal = await repos.getGoal(req.principal!.userId, param(req, 'goalId'));
    if (!goal) throw notFound('That commitment does not exist.');
    const refreshed = await refreshGoalChainState(goal);
    const transactions = await repos.listChainTx(goal.goalId);
    res.json({ ...(await goalView(refreshed)), transactions });
  }));

  /** The client reports the transaction its wallet submitted. */
  router.post('/:goalId/transaction', requireAuth, validate(recordGoalTxSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof recordGoalTxSchema>>(req);
    const goal = await repos.getGoal(req.principal!.userId, param(req, 'goalId'));
    if (!goal) throw notFound('That commitment does not exist.');

    await recordTx({
      txHash: input.txHash, goalId: goal.goalId, kind: input.kind, status: 'pending',
      chainId: goal.chainId, simulated: providers().mode === 'demo',
      createdAt: new Date().toISOString(),
    });

    const next = {
      ...goal,
      createTxHash: input.kind === 'create' ? input.txHash : goal.createTxHash,
      onChainGoalId: input.onChainGoalId ?? goal.onChainGoalId,
      chainStatus: input.kind === 'create' ? ('submitted' as const) : goal.chainStatus,
      updatedAt: new Date().toISOString(),
    };
    await repos.saveGoal(next);
    res.json({ goal: await refreshGoalChainState(next) });
  }));

  router.get('/:goalId/evaluation', requireAuth, handler(async (req, res) => {
    const goal = await repos.getGoal(req.principal!.userId, param(req, 'goalId'));
    if (!goal) throw notFound('That commitment does not exist.');
    res.json({ evaluation: await evaluateGoal(goal) });
  }));

  router.post('/:goalId/settle', requireAuth, rateLimit('default'), validate(settleGoalSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof settleGoalSchema>>(req);
    const goal = await repos.getGoal(req.principal!.userId, param(req, 'goalId'));
    if (!goal) throw notFound('That commitment does not exist.');

    const result = await settleGoal(req.principal!, await refreshGoalChainState(goal), input.idempotencyKey);
    res.json({
      goal: result.goal,
      evaluation: result.evaluation,
      txHash: result.txHash,
      simulated: result.simulated,
      explorerUrl: result.simulated ? undefined : `${chainConfig.explorerUrl}/tx/${result.txHash}`,
    });
  }));

  return router;
}
