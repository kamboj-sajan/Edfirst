'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { Button, Callout, Card, Field, Input } from '@/components/ui';
import { Wordmark } from '@/components/shell';

export default function VerifyPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await api.post('/v1/auth/verify', { email, code });
      router.push('/dashboard');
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
        <h1 className="text-xl font-semibold text-[var(--ink)]">Verify your email</h1>
        <p className="mt-1 text-[13px] text-[var(--ink-3)]">Enter the code we sent you.</p>

        <form onSubmit={submit} className="mt-6 space-y-4">
          <Field label="Email" required>
            {(id) => <Input id={id} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}
          </Field>
          <Field label="Verification code" required>
            {(id) => <Input id={id} required inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} />}
          </Field>

          {error ? <Callout tone="danger">{error}</Callout> : null}

          <Button type="submit" variant="primary" size="lg" loading={busy} className="w-full">Verify</Button>
        </form>
      </Card>
    </div>
  );
}
