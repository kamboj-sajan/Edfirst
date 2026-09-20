'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useConfig, useMe, useOnboarding } from '@/lib/hooks';
import { Button, Callout, Card, Checkbox, Field, Input, LoadingPanel, Select } from '@/components/ui';
import { Wordmark } from '@/components/shell';
import { WalletPanel } from '@/components/wallet';

const INTERESTS = [
  'Statistics', 'Mathematics', 'Computer science', 'Biology', 'Economics',
  'Physics', 'Chemistry', 'Languages', 'History', 'Medicine', 'Engineering', 'Law',
];

export default function OnboardingPage() {
  const router = useRouter();
  const { data: me, isLoading } = useMe();
  const { data: config } = useConfig();
  const onboarding = useOnboarding();

  const [displayName, setDisplayName] = useState('');
  const [language, setLanguage] = useState('en');
  const [timezone, setTimezone] = useState('UTC');
  const [interests, setInterests] = useState<string[]>([]);

  useEffect(() => {
    if (!me) return;
    setDisplayName(me.profile.displayName);
    setLanguage(me.profile.preferredLanguage);
    // Default to the browser's own zone: streaks are counted in it.
    setTimezone(me.profile.timezone !== 'UTC'
      ? me.profile.timezone
      : Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  }, [me]);

  if (isLoading) return <LoadingPanel />;

  const toggle = (value: string) =>
    setInterests((current) =>
      current.includes(value) ? current.filter((i) => i !== value) : [...current, value].slice(0, 12));

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    onboarding.mutate(
      { displayName, preferredLanguage: language, timezone, interests },
      { onSuccess: () => router.push('/dashboard') },
    );
  };

  return (
    <div className="mx-auto w-full max-w-2xl px-5 py-10">
      <Wordmark dark />
      <h1 className="mt-8 text-2xl font-semibold tracking-tight text-[var(--ink)]">Set up your learning</h1>
      <p className="mt-2 text-[14px] text-[var(--ink-2)]">
        Four quick things. You can change any of them later on your profile.
      </p>

      <form onSubmit={submit} className="mt-8 space-y-4">
        <Card className="space-y-4 p-5">
          <Field label="Display name" required>
            {(id) => <Input id={id} required value={displayName} onChange={(e) => setDisplayName(e.target.value)} />}
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Preferred language" hint="Notes, quizzes and tutor answers use this.">
              {(id) => (
                <Select id={id} value={language} onChange={(e) => setLanguage(e.target.value)}>
                  {(config?.languages ?? [{ code: 'en', label: 'English', nativeLabel: 'English' }]).map((l) => (
                    <option key={l.code} value={l.code}>{l.label} — {l.nativeLabel}</option>
                  ))}
                </Select>
              )}
            </Field>

            <Field label="Timezone" hint="Your streak counts days in this zone.">
              {(id) => (
                <Select id={id} value={timezone} onChange={(e) => setTimezone(e.target.value)}>
                  {Array.from(new Set([
                    timezone, 'UTC', 'Asia/Kolkata', 'Asia/Tokyo', 'Europe/London', 'Europe/Berlin',
                    'Europe/Lisbon', 'America/New_York', 'America/Los_Angeles', 'Australia/Sydney',
                  ])).map((zone) => <option key={zone} value={zone}>{zone}</option>)}
                </Select>
              )}
            </Field>
          </div>

          <fieldset>
            <legend className="mb-2 text-[13px] font-medium text-[var(--ink-2)]">Learning interests</legend>
            <div className="flex flex-wrap gap-2">
              {INTERESTS.map((interest) => {
                const active = interests.includes(interest);
                return (
                  <button
                    key={interest}
                    type="button"
                    onClick={() => toggle(interest)}
                    aria-pressed={active}
                    className={
                      'rounded-full border px-3 py-1.5 text-[12px] transition-colors ' +
                      (active
                        ? 'border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary)]'
                        : 'border-[var(--line-strong)] text-[var(--ink-2)] hover:bg-[var(--surface-2)]')
                    }
                  >
                    {interest}
                  </button>
                );
              })}
            </div>
          </fieldset>
        </Card>

        <Card className="p-5">
          <h2 className="text-[15px] font-semibold text-[var(--ink)]">Connect a wallet (optional)</h2>
          <p className="mt-1 text-[13px] text-[var(--ink-3)]">
            Only needed if you want to stake on a learning commitment. Every other feature works without one.
          </p>
          <div className="mt-4"><WalletPanel /></div>
        </Card>

        {onboarding.isError ? <Callout tone="danger">{(onboarding.error as Error).message}</Callout> : null}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => router.push('/dashboard')}>Skip for now</Button>
          <Button type="submit" variant="primary" size="lg" loading={onboarding.isPending}>Start learning</Button>
        </div>
      </form>
    </div>
  );
}
