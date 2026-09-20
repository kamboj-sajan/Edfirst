'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useConfig, useCourses, useCreateGoal, useGoalPreview, useMe } from '@/lib/hooks';
import { formatTokenAmount, parseTokenAmount } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import {
  Badge, Button, Callout, Card, CardHeader, Checkbox, Field, Input, Select, SimulatedBadge, useToast,
} from '@/components/ui';
import { NetworkBadge, WalletPanel, useWallet } from '@/components/wallet';

export default function NewGoalPage() {
  const router = useRouter();
  const toast = useToast();
  const { data: config } = useConfig();
  const { data: me } = useMe();
  const { data: courses } = useCourses();
  const createGoal = useCreateGoal();
  const wallet = useWallet();

  const [courseId, setCourseId] = useState('');
  const { data: preview } = useGoalPreview(courseId);

  const [type, setType] = useState<'min_quiz_score' | 'complete_lectures'>('min_quiz_score');
  const [lectureIds, setLectureIds] = useState<string[]>([]);
  const [minScorePct, setMinScorePct] = useState(70);
  const [deadline, setDeadline] = useState('');
  const [stake, setStake] = useState('1');
  const [attempts, setAttempts] = useState(3);
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const target = new Date(Date.now() + 14 * 86_400_000);
    setDeadline(target.toISOString().slice(0, 10));
  }, []);

  useEffect(() => {
    if (!courseId && courses?.length) setCourseId(courses[0]!.courseId);
  }, [courses, courseId]);

  const walletReady = !!me?.profile.walletAddress && !!me.profile.walletVerifiedAt;
  const terms = preview?.terms as Record<string, unknown> | undefined;
  const decimals = config?.chain.stakeTokenDecimals ?? 18;
  const symbol = config?.chain.stakeTokenSymbol ?? 'EDU';

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(undefined);
    setBusy(true);
    try {
      const amount = parseTokenAmount(stake, decimals);
      const created = await createGoal.mutateAsync({
        courseId, type, lectureIds,
        minScorePct: type === 'min_quiz_score' ? minScorePct : undefined,
        deadline: new Date(`${deadline}T23:59:59Z`).toISOString(),
        stakeAmount: amount,
        walletAddress: me!.profile.walletAddress,
        maxQualifyingAttempts: attempts,
      });

      // In connected mode the learner's own wallet submits the transaction.
      if (!created.simulated && created.transaction) {
        const tx = created.transaction as {
          args: { termsHash: string; deadline: number; token: string; amount: string };
          value: string;
        };
        const hash = await wallet.createCommitment({
          termsHash: tx.args.termsHash, deadline: tx.args.deadline,
          token: tx.args.token, amount: tx.args.amount, value: tx.value,
        });
        if (!hash) { setError(wallet.error ?? 'The transaction was not sent.'); setBusy(false); return; }
        await api.post(`/v1/goals/${created.goal.goalId}/transaction`, { txHash: hash, kind: 'create' });
      }

      toast(created.simulated ? 'Commitment created (simulated).' : 'Commitment submitted to the network.', 'accent');
      router.push(`/goals/${created.goal.goalId}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        breadcrumb={<Link href="/goals" className="hover:underline">Commitments</Link>}
        title="New learning commitment"
        description="Everything below is fixed when you stake, and shown here before you do."
        actions={<NetworkBadge />}
      />

      <form onSubmit={submit} className="mx-auto max-w-2xl space-y-5 px-5 py-6 sm:px-8">
        {!walletReady ? (
          <Card className="p-5">
            <h2 className="text-[15px] font-semibold text-[var(--ink)]">First, link a wallet</h2>
            <p className="mt-1.5 text-[13px] text-[var(--ink-3)]">
              A commitment needs a verified wallet. Linking asks for a signature only — it moves nothing.
            </p>
            <div className="mt-4"><WalletPanel /></div>
          </Card>
        ) : null}

        <Card>
          <CardHeader title="The goal" />
          <div className="space-y-4 px-5 pb-5">
            <Field label="Course" required>
              {(id) => (
                <Select id={id} value={courseId} onChange={(event) => { setCourseId(event.target.value); setLectureIds([]); }}>
                  {(courses ?? []).map((course) => (
                    <option key={course.courseId} value={course.courseId}>{course.title}</option>
                  ))}
                </Select>
              )}
            </Field>

            <Field label="What are you committing to?">
              {(id) => (
                <Select id={id} value={type} onChange={(event) => setType(event.target.value as typeof type)}>
                  <option value="min_quiz_score">Reach a minimum quiz score</option>
                  <option value="complete_lectures">Complete specific lectures</option>
                </Select>
              )}
            </Field>

            <fieldset>
              <legend className="mb-2 text-[13px] font-medium text-[var(--ink-2)]">
                Lectures {lectureIds.length ? `(${lectureIds.length} selected)` : ''}
              </legend>
              <div className="space-y-1.5">
                {(preview?.lectures ?? []).map((lecture) => (
                  <Checkbox
                    key={lecture.lectureId}
                    checked={lectureIds.includes(lecture.lectureId)}
                    onChange={(event) => setLectureIds((current) =>
                      event.target.checked
                        ? [...current, lecture.lectureId]
                        : current.filter((id) => id !== lecture.lectureId))}
                    label={lecture.title}
                    description={lecture.sourceType}
                  />
                ))}
                {preview && preview.lectures.length === 0 ? (
                  <p className="text-[12px] text-[var(--ink-3)]">
                    This course has no processed lectures with a quiz yet.
                  </p>
                ) : null}
              </div>
            </fieldset>

            {type === 'min_quiz_score' ? (
              <Field label="Minimum score" hint="Measured on a qualifying attempt, not a practice one.">
                {(id) => (
                  <div className="flex items-center gap-3">
                    <input
                      id={id} type="range" min={40} max={100} step={5} value={minScorePct}
                      onChange={(event) => setMinScorePct(Number(event.target.value))}
                      className="flex-1 accent-[var(--primary)]"
                    />
                    <span className="w-12 text-right text-[14px] font-semibold tabular-nums text-[var(--ink)]">
                      {minScorePct}%
                    </span>
                  </div>
                )}
              </Field>
            ) : null}

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Deadline" required>
                {(id) => (
                  <Input id={id} type="date" required value={deadline}
                    min={new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}
                    onChange={(event) => setDeadline(event.target.value)} />
                )}
              </Field>
              <Field label="Qualifying attempts allowed" hint="Practice attempts stay unlimited.">
                {(id) => (
                  <Select id={id} value={attempts} onChange={(event) => setAttempts(Number(event.target.value))}>
                    {[1, 2, 3, 5].map((value) => <option key={value} value={value}>{value}</option>)}
                  </Select>
                )}
              </Field>
            </div>
          </div>
        </Card>

        <Card>
          <CardHeader title="The stake" description="Held by the contract until the goal is settled." />
          <div className="space-y-4 px-5 pb-5">
            <Field label={`Amount (${symbol})`} required>
              {(id) => (
                <Input id={id} required inputMode="decimal" value={stake}
                  onChange={(event) => setStake(event.target.value)} />
              )}
            </Field>

            <dl className="space-y-1.5 rounded-[var(--radius-control)] bg-[var(--surface-2)] px-4 py-3 text-[12.5px]">
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--ink-3)]">If you meet the goal</dt>
                <dd className="font-medium text-[var(--ink)]">Your whole stake is returned</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--ink-3)]">If you miss it</dt>
                <dd className="font-medium text-[var(--ink)]">
                  {Number(terms?.missedRefundBps ?? 0) > 0
                    ? `${Number(terms!.missedRefundBps) / 100}% returned, the rest forfeited`
                    : 'The stake is forfeited'}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--ink-3)]">Forfeited stakes go to</dt>
                <dd className="font-medium text-[var(--ink)]">{String(terms?.forfeitDestination ?? 'the contract treasury')}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--ink-3)]">Proctoring</dt>
                <dd className="font-medium text-[var(--ink)]">
                  {terms?.proctoringRequired ? 'Required for qualifying attempts' : 'Not required'}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--ink-3)]">If settlement becomes unavailable</dt>
                <dd className="font-medium text-[var(--ink)]">You can reclaim the stake yourself</dd>
              </div>
            </dl>

            {config?.mode === 'demo' ? (
              <Callout tone="simulated" title="Demo mode">
                No transaction is sent and no funds move. The commitment and its settlement are simulated by the
                server and labelled as simulated everywhere they appear. <SimulatedBadge />
              </Callout>
            ) : !config?.chain.contractAddress ? (
              <Callout tone="warn" title="No staking contract configured">
                This deployment has no contract address set, so commitments cannot be created. Deploy
                <code> LearningCommitment.sol </code> and set <code>EDFIRST_STAKING_CONTRACT_ADDRESS</code>.
              </Callout>
            ) : (
              <Callout tone="neutral">
                Your wallet will ask you to confirm a transaction on {config.chain.chainName}. Test tokens are
                available from the <a href={config.chain.faucetUrl} target="_blank" rel="noreferrer" className="text-[var(--primary)] underline">faucet</a>.
              </Callout>
            )}

            <Checkbox
              checked={accepted}
              onChange={(event) => setAccepted(event.target.checked)}
              label="I understand these terms and that they cannot change after I stake."
              description="The terms above are hashed and recorded with the commitment."
            />

            {error ? <Callout tone="danger">{error}</Callout> : null}
          </div>
        </Card>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => router.back()}>Cancel</Button>
          <Button
            type="submit"
            variant="primary"
            size="lg"
            loading={busy || createGoal.isPending}
            disabled={!walletReady || !accepted || lectureIds.length === 0 || !config?.chain.enabled}
          >
            {config?.mode === 'demo' ? 'Create simulated commitment' : `Stake ${stake} ${symbol}`}
          </Button>
        </div>
      </form>
    </>
  );
}
