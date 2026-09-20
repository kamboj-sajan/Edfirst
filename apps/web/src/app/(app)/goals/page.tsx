'use client';

import Link from 'next/link';
import { useConfig, useGoals } from '@/lib/hooks';
import { formatDate, formatTokenAmount, relativeTime, shortHash } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import {
  Badge, Button, Callout, Card, EmptyState, ErrorNote, LoadingPanel, ProgressBar, SimulatedBadge,
} from '@/components/ui';
import { NetworkBadge } from '@/components/wallet';

const OUTCOME_TONE = {
  achieved: 'accent', missed: 'danger', partial: 'warn', void: 'neutral',
} as const;

export default function GoalsPage() {
  const { data: goals, isLoading, error, refetch } = useGoals();
  const { data: config } = useConfig();

  if (isLoading) return <LoadingPanel label="Loading commitments" />;
  if (error) return <div className="p-8"><ErrorNote error={error} retry={refetch} /></div>;

  const active = (goals ?? []).filter((g) => g.chainStatus !== 'settled' && g.chainStatus !== 'cancelled');
  const past = (goals ?? []).filter((g) => g.chainStatus === 'settled' || g.chainStatus === 'cancelled');

  return (
    <>
      <PageHeader
        title="Learning commitments"
        description="Stake a small amount on finishing something by a date. Entirely optional — every other feature works without a wallet."
        actions={
          <>
            <NetworkBadge />
            <Link href="/goals/new"><Button variant="primary">New commitment</Button></Link>
          </>
        }
      />

      <div className="mx-auto max-w-4xl space-y-5 px-5 py-6 sm:px-8">
        <Callout tone="neutral" title="How settlement works">
          The contract holds your stake and decides who may settle it, once, against terms fixed when you staked.
          EdFirst checks whether you met the goal from the evidence it recorded, then submits that result. If
          settlement ever becomes unavailable, you can reclaim your whole stake yourself once the deadline has
          passed by a margin.
        </Callout>

        {active.length === 0 && past.length === 0 ? (
          <Card>
            <EmptyState
              title="No commitments yet"
              description="A commitment is a deadline you put something behind. Completion means demonstrated coverage plus a qualifying quiz score — opening a page never counts."
              action={<Link href="/goals/new"><Button variant="primary" size="sm">Set your first commitment</Button></Link>}
            />
          </Card>
        ) : null}

        {active.length ? (
          <section className="space-y-3">
            <h2 className="text-[15px] font-semibold text-[var(--ink)]">Active</h2>
            {active.map((goal) => (
              <Card key={goal.goalId} className="p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link href={`/goals/${goal.goalId}`} className="text-[14px] font-semibold text-[var(--ink)] hover:text-[var(--primary)]">
                      {goal.terms.type === 'min_quiz_score'
                        ? `Score at least ${goal.terms.minScorePct}%`
                        : `Complete ${goal.terms.lectureIds.length} lecture${goal.terms.lectureIds.length === 1 ? '' : 's'}`}
                    </Link>
                    <p className="mt-1 text-[12px] text-[var(--ink-3)]">
                      Deadline {formatDate(goal.terms.deadline)} · {relativeTime(goal.terms.deadline)}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <Badge tone="primary">
                      {formatTokenAmount(goal.stake.amount, goal.stake.decimals, goal.stake.symbol)}
                    </Badge>
                    <Badge tone={goal.chainStatus === 'active' ? 'accent' : 'neutral'}>{goal.chainStatus}</Badge>
                    {config?.mode === 'demo' ? <SimulatedBadge /> : null}
                  </div>
                </div>

                <div className="mt-3">
                  <ProgressBar value={goal.progressPct} label="Progress toward the goal" />
                </div>

                {goal.terms.proctoringRequired ? (
                  <p className="mt-2 text-[11px] text-[var(--warn)]">
                    Quiz attempts for this commitment are proctored, as disclosed before you staked.
                  </p>
                ) : null}

                {goal.evaluation.blockedBy === 'pending_proctoring_review' ? (
                  <Callout tone="warn" title="Waiting on an integrity review">
                    An attempt was flagged and has not been reviewed yet. Settlement waits — your stake is neither
                    released nor forfeited in the meantime.
                  </Callout>
                ) : null}

                <div className="mt-3 flex flex-wrap gap-2">
                  <Link href={`/goals/${goal.goalId}`}><Button size="sm" variant="secondary">Open</Button></Link>
                  {goal.createTxHash ? (
                    <span className="self-center font-mono text-[11px] text-[var(--ink-3)]">
                      {shortHash(goal.createTxHash)}
                    </span>
                  ) : null}
                </div>
              </Card>
            ))}
          </section>
        ) : null}

        {past.length ? (
          <section className="space-y-3">
            <h2 className="text-[15px] font-semibold text-[var(--ink)]">Settled</h2>
            {past.map((goal) => (
              <Card key={goal.goalId} className="p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <Link href={`/goals/${goal.goalId}`} className="text-[14px] font-medium text-[var(--ink)] hover:text-[var(--primary)]">
                      {goal.terms.type === 'min_quiz_score'
                        ? `Score at least ${goal.terms.minScorePct}%`
                        : `Complete ${goal.terms.lectureIds.length} lectures`}
                    </Link>
                    <p className="mt-0.5 text-[12px] text-[var(--ink-3)]">
                      Settled {relativeTime(goal.updatedAt)}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {goal.settlement ? (
                      <Badge tone={OUTCOME_TONE[goal.settlement.outcome]}>{goal.settlement.outcome}</Badge>
                    ) : null}
                    {config?.mode === 'demo' ? <SimulatedBadge /> : null}
                  </div>
                </div>
              </Card>
            ))}
          </section>
        ) : null}
      </div>
    </>
  );
}
