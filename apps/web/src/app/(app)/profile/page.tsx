'use client';

import { useEffect, useState } from 'react';
import { useConfig, useMe, usePoints, useStreak, useUpdateProfile } from '@/lib/hooks';
import { formatDate, relativeTime } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import {
  Badge, Button, Callout, Card, CardHeader, Checkbox, Field, Input, LoadingPanel,
  Select, useToast,
} from '@/components/ui';
import { StatTile, StreakStrip } from '@/components/charts';
import { WalletPanel } from '@/components/wallet';

const ACHIEVEMENTS: Record<string, { title: string; body: string }> = {
  first_lecture: { title: 'First lecture completed', body: 'You finished a lecture end to end.' },
  seven_day_streak: { title: 'Seven-day streak', body: 'You studied seven days running.' },
  first_approved_explanation: { title: 'First explanation approved', body: 'You taught someone else.' },
  first_goal_settled: { title: 'First commitment settled', body: 'You saw a commitment through.' },
};

export default function ProfilePage() {
  const { data: me, isLoading } = useMe();
  const { data: config } = useConfig();
  const { data: points } = usePoints();
  const { data: streak } = useStreak();
  const update = useUpdateProfile();
  const toast = useToast();

  const [form, setForm] = useState({ displayName: '', preferredLanguage: 'en', timezone: 'UTC' });

  useEffect(() => {
    if (!me) return;
    setForm({
      displayName: me.profile.displayName,
      preferredLanguage: me.profile.preferredLanguage,
      timezone: me.profile.timezone,
    });
  }, [me]);

  if (isLoading || !me) return <LoadingPanel />;

  return (
    <>
      <PageHeader
        title="Profile and preferences"
        description="How EdFirst addresses you, which language it generates in, and how your days are counted."
      />

      <div className="mx-auto max-w-3xl space-y-5 px-5 py-6 sm:px-8">
        <div className="grid gap-3 sm:grid-cols-3">
          <StatTile label="Points" value={me.points} tone="primary" />
          <StatTile
            label="Streak"
            value={streak?.current ?? 0}
            unit="days"
            tone="accent"
            sublabel={<StreakStrip current={streak?.current ?? 0} longest={streak?.longest ?? 0} timezone={streak?.timezone} />}
          />
          <StatTile label="Achievements" value={me.achievements.length} />
        </div>

        <Card>
          <CardHeader title="Your details" />
          <form
            className="space-y-4 px-5 pb-5"
            onSubmit={(event) => {
              event.preventDefault();
              update.mutate(form, { onSuccess: () => toast('Profile saved.', 'accent') });
            }}
          >
            <Field label="Display name" required>
              {(id) => (
                <Input id={id} required value={form.displayName}
                  onChange={(e) => setForm((f) => ({ ...f, displayName: e.target.value }))} />
              )}
            </Field>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Preferred language" hint="Notes, quizzes and tutor answers use this.">
                {(id) => (
                  <Select id={id} value={form.preferredLanguage}
                    onChange={(e) => setForm((f) => ({ ...f, preferredLanguage: e.target.value }))}>
                    {(config?.languages ?? []).map((l) => (
                      <option key={l.code} value={l.code}>{l.label} — {l.nativeLabel}</option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Timezone" hint={streak?.rule}>
                {(id) => (
                  <Select id={id} value={form.timezone}
                    onChange={(e) => setForm((f) => ({ ...f, timezone: e.target.value }))}>
                    {Array.from(new Set([
                      form.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone, 'UTC',
                      'Asia/Kolkata', 'Asia/Tokyo', 'Europe/London', 'Europe/Berlin', 'Europe/Lisbon',
                      'America/New_York', 'America/Los_Angeles', 'Australia/Sydney',
                    ].filter(Boolean))).map((zone) => <option key={zone} value={zone}>{zone}</option>)}
                  </Select>
                )}
              </Field>
            </div>

            <Checkbox
              checked={me.profile.leaderboardVisible !== false}
              onChange={(event) => update.mutate({ leaderboardVisible: event.target.checked })}
              label="Show my name on leaderboards"
            />

            <div className="flex justify-end">
              <Button type="submit" variant="primary" loading={update.isPending}>Save changes</Button>
            </div>
          </form>
        </Card>

        <Card>
          <CardHeader title="Wallet" description="Only needed for learning commitments." />
          <div className="px-5 pb-5"><WalletPanel /></div>
        </Card>

        {me.achievements.length ? (
          <Card>
            <CardHeader title="Achievements" />
            <ul className="grid gap-3 px-5 pb-5 sm:grid-cols-2">
              {me.achievements.map((achievement) => {
                const meta = ACHIEVEMENTS[achievement.code];
                return (
                  <li key={achievement.code} className="rounded-[var(--radius-control)] border border-[var(--line)] px-4 py-3">
                    <p className="text-[13px] font-medium text-[var(--ink)]">{meta?.title ?? achievement.code}</p>
                    <p className="mt-0.5 text-[12px] text-[var(--ink-3)]">{meta?.body}</p>
                    <p className="mt-1 text-[11px] text-[var(--ink-3)]">Earned {relativeTime(achievement.earnedAt)}</p>
                  </li>
                );
              })}
            </ul>
          </Card>
        ) : null}

        {points?.events.length ? (
          <Card>
            <CardHeader title="Points history" description="Every award, and what earned it." />
            <ul className="max-h-80 divide-y divide-[var(--line)] overflow-y-auto">
              {points.events.slice(0, 30).map((event) => (
                <li key={event.eventId} className="flex items-center justify-between gap-3 px-5 py-2.5">
                  <div className="min-w-0">
                    <p className="text-[12.5px] text-[var(--ink-2)]">
                      {points.rules.find((r) => r.id === event.rule)?.label ?? event.rule}
                    </p>
                    <p className="text-[11px] text-[var(--ink-3)]">{formatDate(event.at)}</p>
                  </div>
                  <span className="shrink-0 text-[13px] font-semibold tabular-nums text-[var(--accent)]">
                    +{event.points}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}

        <Callout tone="neutral" title="About your data">
          Material you upload to a personal course stays private to you and is never retrievable by another
          learner’s tutor. Deleting a lecture removes its source file and its retrieval records together.
        </Callout>
      </div>
    </>
  );
}
