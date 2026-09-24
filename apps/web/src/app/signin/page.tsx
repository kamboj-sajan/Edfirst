'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { useConfig, useSignIn } from '@/lib/hooks';
import { Button, Callout, Card, Field, Input, LoadingPanel } from '@/components/ui';
import { Wordmark } from '@/components/shell';
import { IssuerSignIn, useAuthMode } from '@/components/auth-provider';

const DEMO_ACCOUNTS = [
  { email: 'student@edfirst.demo', label: 'Asha Menon', role: 'Student', blurb: 'Progress, a live commitment, a five-day streak' },
  { email: 'instructor@edfirst.demo', label: 'Dr Priya Raman', role: 'Instructor', blurb: 'Analytics, insights, a flagged attempt to review' },
  { email: 'admin@edfirst.demo', label: 'Sam Okafor', role: 'Administrator', blurb: 'Processing jobs and platform settings' },
];

function SignInForm() {
  const router = useRouter();
  const params = useSearchParams();
  const signIn = useSignIn();
  const { data: config } = useConfig();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const next = params.get('next') || '/dashboard';
  const demo = params.get('demo') === '1';

  const authMode = useAuthMode();

  useEffect(() => {
    if (demo && config?.mode === 'demo') {
      setEmail('student@edfirst.demo');
      setPassword('LearnSmarter2026');
    }
  }, [demo, config?.mode]);

  // With an external issuer there is no password for this application to
  // check, so the built-in form below is not just unused — it cannot work.
  if (authMode.kind === 'oidc') return <IssuerSignIn next={next} />;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    signIn.mutate({ email, password }, { onSuccess: () => router.push(next) });
  };

  const quickSignIn = (address: string) => {
    signIn.mutate(
      { email: address, password: 'LearnSmarter2026' },
      { onSuccess: () => router.push(next) },
    );
  };

  return (
    <div className="mx-auto w-full max-w-md px-5 py-10">
      <Link href="/" className="mb-8 inline-block"><Wordmark dark /></Link>
      <Card className="p-6">
        <h1 className="text-xl font-semibold text-[var(--ink)]">Sign in</h1>
        <p className="mt-1 text-[13px] text-[var(--ink-3)]">Pick up where you left off.</p>

        <form onSubmit={submit} className="mt-6 space-y-4">
          <Field label="Email" required>
            {(id) => (
              <Input
                id={id} type="email" autoComplete="email" required value={email}
                onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com"
              />
            )}
          </Field>
          <Field label="Password" required>
            {(id) => (
              <Input
                id={id} type="password" autoComplete="current-password" required value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            )}
          </Field>

          {signIn.isError ? <Callout tone="danger">{(signIn.error as Error).message}</Callout> : null}

          <Button type="submit" variant="primary" size="lg" loading={signIn.isPending} className="w-full">
            Sign in
          </Button>
        </form>

        <div className="mt-4 flex justify-between text-[12px]">
          <Link href="/forgot-password" className="text-[var(--primary)] hover:underline">Forgot your password?</Link>
          <Link href="/signup" className="text-[var(--primary)] hover:underline">Create an account</Link>
        </div>
      </Card>

      {config?.mode === 'demo' ? (
        <Card className="mt-4 p-5">
          <h2 className="text-[13px] font-semibold text-[var(--ink)]">Seeded demo accounts</h2>
          <p className="mt-1 text-[12px] text-[var(--ink-3)]">
            Each one sees the same sample course from a different angle. Password for all three:{' '}
            <code className="rounded bg-[var(--surface-2)] px-1 py-0.5">LearnSmarter2026</code>
          </p>
          <ul className="mt-3 space-y-2">
            {DEMO_ACCOUNTS.map((account) => (
              <li key={account.email}>
                <button
                  type="button"
                  onClick={() => quickSignIn(account.email)}
                  disabled={signIn.isPending}
                  className="w-full rounded-[var(--radius-control)] border border-[var(--line)] px-3 py-2.5 text-left transition-colors hover:border-[var(--primary)]/40 hover:bg-[var(--surface-2)] disabled:opacity-60"
                >
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="text-[13px] font-medium text-[var(--ink)]">{account.label}</span>
                    <span className="text-[11px] text-[var(--ink-3)]">{account.role}</span>
                  </span>
                  <span className="mt-0.5 block text-[11px] text-[var(--ink-3)]">{account.blurb}</span>
                </button>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}

export default function SignInPage() {
  return (
    <Suspense fallback={<LoadingPanel />}>
      <SignInForm />
    </Suspense>
  );
}
