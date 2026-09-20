'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { Button, Callout, Card, Field, Input } from '@/components/ui';
import { Wordmark } from '@/components/shell';

export default function ResetPasswordPage() {
  const router = useRouter();
  const [form, setForm] = useState({ email: '', code: '', password: '' });
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const set = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setForm((current) => ({ ...current, [key]: event.target.value }));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await api.post('/v1/auth/reset-password', form);
      router.push('/signin');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-md px-5 py-10">
      <Link href="/" className="mb-8 inline-block"><Wordmark dark /></Link>
      <Card className="p-6">
        <h1 className="text-xl font-semibold text-[var(--ink)]">Choose a new password</h1>

        <form onSubmit={submit} className="mt-6 space-y-4">
          <Field label="Email" required>
            {(id) => <Input id={id} type="email" required value={form.email} onChange={set('email')} />}
          </Field>
          <Field label="Reset code" required>
            {(id) => <Input id={id} required inputMode="numeric" value={form.code} onChange={set('code')} placeholder="6 digits" />}
          </Field>
          <Field label="New password" required hint="At least 10 characters.">
            {(id) => (
              <Input id={id} type="password" required minLength={10} value={form.password}
                autoComplete="new-password" onChange={set('password')} />
            )}
          </Field>

          {error ? <Callout tone="danger">{error}</Callout> : null}

          <Button type="submit" variant="primary" size="lg" loading={busy} className="w-full">
            Set new password
          </Button>
        </form>
      </Card>
    </div>
  );
}
