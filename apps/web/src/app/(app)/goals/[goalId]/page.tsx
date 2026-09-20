'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { useConfig, useGoal, useSettleGoal } from '@/lib/hooks';
import { formatDate, formatDateTime, formatTokenAmount, relativeTime, shortHash } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import {
  Badge, Button, Callout, Card, CardHeader, ErrorNote, LoadingPanel, ProgressBar,
  SimulatedBadge, useToast,
} from '@/components/ui';

export default function GoalDetailPage() {
  const params = useParams<{ goalId: string }>();
  const { data: goal, isLoading, error, refetch } = useGoal(params.goalId);
  const { data: config } = useConfig();
  const settle = useSettleGoal(params.goalId);
  const toast = useToast();
  const [settleError, setSettleError] = useState<string | undefined>();
  const [idempotencyKey] = useState(() => `settle-${params.goalId}-${Date.now()}`);

  if (isLoading) return <LoadingPanel label="Loading commitment" />;
  if (error) return <div className="p-8"><ErrorNote error={error} retry={refetch} /></div>;
  if (!goal) return null;

  const settled = goal.chainStatus === 'settled';
  const blocked = goal.evaluation.blockedBy === 'pending_proctoring_review';
  const simulated = config?.mode === 'demo';

  return (
    <>
      <PageHeader
        breadcrumb={<Link href="/goals" className="hover:underline">Commitments</Link>}
        title={
          goal.terms.type === 'min_quiz_score'
            ? `Score at least ${goal.terms.minScorePct}%`
            : `Complete ${goal.terms.lectureIds.length} lecture${goal.terms.lectureIds.length === 1 ? '' : 's'}`
        }
        description={`Deadline ${formatDate(goal.terms.deadline)} · ${relativeTime(goal.terms.deadline)}`}
        actions={
          <>
            <Badge tone={settled ? 'neutral' : 'accent'}>{goal.chainStatus}</Badge>
            {simulated ? <SimulatedBadge /> : null}
          </>
        }
      />

      <div className="mx-auto max-w-3xl space-y-5 px-5 py-6 sm:px-8">
        <Card className="p-5">
          <ProgressBar value={goal.progressPct} label="Progress toward the goal" />
          <dl className="mt-4 grid gap-3 sm:grid-cols-2">
            <div>
              <dt className="text-[11px] uppercase tracking-wide text-[var(--ink-3)]">Stake</dt>
              <dd className="mt-0.5 text-[14px] font-semibold text-[var(--ink)]">
                {formatTokenAmount(goal.stake.amount, goal.stake.decimals, goal.stake.symbol)}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] uppercase tracking-wide text-[var(--ink-3)]">Current assessment</dt>
              <dd className="mt-0.5 text-[14px] font-semibold text-[var(--ink)]">{goal.evaluation.outcome}</dd>
            </div>
            <div>
              <dt className="text-[11px] uppercase tracking-wide text-[var(--ink-3)]">Qualifying attempts</dt>
              <dd className="mt-0.5 text-[13px] text-[var(--ink-2)]">
                Up to {goal.terms.maxQualifyingAttempts}, on quiz version{' '}
                {Object.values(goal.terms.quizVersions).join(', ') || '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] uppercase tracking-wide text-[var(--ink-3)]">Proctoring</dt>
              <dd className="mt-0.5 text-[13px] text-[var(--ink-2)]">
                {goal.terms.proctoringRequired ? 'Required for qualifying attempts' : 'Not required'}
              </dd>
            </div>
          </dl>
        </Card>

        {blocked ? (
          <Callout tone="warn" title="Settlement is waiting on an integrity review">
            An attempt counted toward this commitment was flagged and has not been reviewed yet. Until an instructor
            decides, the stake is neither released nor forfeited.
          </Callout>
        ) : null}

        {goal.evaluation.reasons.length && !settled ? (
          <Card>
            <CardHeader title="What is still outstanding" />
            <ul className="space-y-1.5 px-5 pb-5">
              {goal.evaluation.reasons.map((reason, index) => (
                <li key={index} className="flex gap-2 text-[13px] text-[var(--ink-2)]">
                  <span className="text-[var(--warn)]" aria-hidden="true">•</span>{reason}
                </li>
              ))}
            </ul>
          </Card>
        ) : null}

        {goal.settlement ? (
          <Card>
            <CardHeader title="Settlement" />
            <dl className="space-y-2 px-5 pb-5 text-[13px]">
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--ink-3)]">Outcome</dt>
                <dd className="font-medium text-[var(--ink)]">{goal.settlement.outcome}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--ink-3)]">Returned to you</dt>
                <dd className="font-medium text-[var(--ink)]">{(goal.settlement.payoutBps ?? 0) / 100}%</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--ink-3)]">Evaluated</dt>
                <dd className="text-[var(--ink-2)]">{formatDateTime(goal.settlement.evaluatedAt)}</dd>
              </div>
            </dl>
          </Card>
        ) : null}

        {goal.transactions?.length ? (
          <Card>
            <CardHeader title="Transactions" />
            <ul className="divide-y divide-[var(--line)]">
              {goal.transactions.map((tx) => (
                <li key={tx.txHash} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
                  <div className="min-w-0">
                    <p className="font-mono text-[12px] text-[var(--ink)]">{shortHash(tx.txHash)}</p>
                    <p className="text-[11px] text-[var(--ink-3)]">{tx.kind} · {tx.status}</p>
                  </div>
                  {tx.simulated ? (
                    <SimulatedBadge what="Simulated transaction" title="No transaction was broadcast. There is no explorer link because there is nothing on chain to link to." />
                  ) : (
                    <a
                      href={`${config?.chain.explorerUrl}/tx/${tx.txHash}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[12px] text-[var(--primary)] hover:underline"
                    >
                      View on explorer
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        ) : null}

        <Card className="p-5">
          <h2 className="text-[15px] font-semibold text-[var(--ink)]">Settle</h2>
          <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--ink-3)]">
            EdFirst evaluates the evidence it recorded and submits the result to the contract. Settling twice is
            rejected, and a replayed request is ignored.
          </p>

          {settleError ? <Callout tone="danger">{settleError}</Callout> : null}

          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              variant="primary"
              disabled={settled}
              loading={settle.isPending}
              onClick={() => {
                setSettleError(undefined);
                settle.mutate(idempotencyKey, {
                  onSuccess: (result) => toast(
                    `Settled: ${result.evaluation.outcome}${result.simulated ? ' (simulated)' : ''}.`,
                    result.evaluation.outcome === 'achieved' ? 'accent' : 'neutral',
                  ),
                  onError: (e) => setSettleError((e as Error).message),
                });
              }}
            >
              {settled ? 'Already settled' : 'Settle this commitment'}
            </Button>
            <Link href={`/lectures/${goal.terms.lectureIds[0]}/quiz?mode=qualifying&goalId=${goal.goalId}`}>
              <Button variant="secondary" disabled={settled}>Take a qualifying attempt</Button>
            </Link>
          </div>
        </Card>

        <p className="text-[11px] text-[var(--ink-3)]">
          Terms hash <span className="font-mono">{goal.termsHash.slice(0, 22)}…</span> — any change to the terms
          would produce a different hash, so what you agreed to cannot be rewritten.
        </p>
      </div>
    </>
  );
}
