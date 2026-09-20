'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useConfig } from '@/lib/hooks';
import { Button, Callout, Card, Field, Input } from '@/components/ui';
import { Wordmark } from '@/components/shell';

export default function ForgotPasswordPage() {
  const { data: config } = useConfig();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | undefined>();

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      const result = await api.post<{ sent: boolean; note?: string }>('/v1/auth/forgot-password', { email });
      setNote(result.note);
      setSent(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-md px-5 py-10">
      <Link href="/" className="mb-8 inline-block"><Wordmark dark /></Link>
      <Card className="p-6">
        <h1 className="text-xl font-semibold text-[var(--ink)]">Reset your password</h1>
        <p className="mt-1 text-[13px] text-[var(--ink-3)]">
          We will send a reset code if an account exists for that address.
        </p>

        {sent ? (
          <div className="mt-6 space-y-4">
            <Callout tone="accent" title="Check your email">
              If that address has an account, a reset code is on its way.
              {note ? <p className="mt-2 text-[var(--ink-3)]">{note}</p> : null}
            </Callout>
            <Button as-child variant="primary" className="w-full" onClick={() => { window.location.href = '/reset-password'; }}>
              Enter the code
            </Button>
          </div>
        ) : (
          <form onSubmit={submit} className="mt-6 space-y-4">
            <Field label="Email" required>
              {(id) => (
                <Input id={id} type="email" required value={email} autoComplete="email"
                  onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
              )}
            </Field>
            {config?.mode === 'demo' ? (
              <Callout tone="neutral">
                Demo mode cannot send email. The reset code is written to the API log instead.
              </Callout>
            ) : null}
            <Button type="submit" variant="primary" size="lg" loading={busy} className="w-full">
              Send reset code
            </Button>
          </form>
        )}

        <p className="mt-4 text-center text-[12px]">
          <Link href="/signin" className="text-[var(--primary)] hover:underline">Back to sign in</Link>
        </p>
      </Card>
    </div>
  );
}
