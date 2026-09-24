'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useSignUp } from '@/lib/hooks';
import { Button, Callout, Card, Field, Input, Select } from '@/components/ui';
import { Wordmark } from '@/components/shell';
import { IssuerSignUp, useAuthMode } from '@/components/auth-provider';

export default function SignUpPage() {
  const authMode = useAuthMode();
  const router = useRouter();
  const signUp = useSignUp();

  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState('student');

  const tooShort = password.length > 0 && password.length < 10;

  // The issuer owns account creation when one is configured; this form has
  // nowhere to send a password.
  if (authMode.kind === 'oidc') return <IssuerSignUp next="/onboarding" />;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (tooShort) return;
    signUp.mutate(
      { email, password, displayName, role },
      { onSuccess: () => router.push('/onboarding') },
    );
  };

  return (
    <div className="mx-auto w-full max-w-md px-5 py-10">
      <Link href="/" className="mb-8 inline-block"><Wordmark dark /></Link>
      <Card className="p-6">
        <h1 className="text-xl font-semibold text-[var(--ink)]">Create your account</h1>
        <p className="mt-1 text-[13px] text-[var(--ink-3)]">
          You can upload your own material straight away. A wallet is never required to learn here.
        </p>

        <form onSubmit={submit} className="mt-6 space-y-4">
          <Field label="Display name" required>
            {(id) => (
              <Input
                id={id} required minLength={2} value={displayName} autoComplete="name"
                onChange={(e) => setDisplayName(e.target.value)} placeholder="How should we address you?"
              />
            )}
          </Field>
          <Field label="Email" required>
            {(id) => (
              <Input
                id={id} type="email" required value={email} autoComplete="email"
                onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com"
              />
            )}
          </Field>
          <Field
            label="Password"
            required
            hint="At least 10 characters."
            error={tooShort ? 'Use at least 10 characters.' : undefined}
          >
            {(id) => (
              <Input
                id={id} type="password" required minLength={10} value={password}
                autoComplete="new-password" onChange={(e) => setPassword(e.target.value)}
              />
            )}
          </Field>
          <Field label="I am here to" hint="Instructors can create shared courses and see course analytics.">
            {(id) => (
              <Select id={id} value={role} onChange={(e) => setRole(e.target.value)}>
                <option value="student">Study</option>
                <option value="instructor">Teach</option>
              </Select>
            )}
          </Field>

          {signUp.isError ? <Callout tone="danger">{(signUp.error as Error).message}</Callout> : null}

          <Button type="submit" variant="primary" size="lg" loading={signUp.isPending} className="w-full">
            Create account
          </Button>
        </form>

        <p className="mt-4 text-center text-[12px] text-[var(--ink-3)]">
          Already have an account? <Link href="/signin" className="text-[var(--primary)] hover:underline">Sign in</Link>
        </p>
      </Card>
    </div>
  );
}
