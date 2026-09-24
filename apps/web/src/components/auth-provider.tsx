'use client';

/**
 * Mounts Clerk only when the server says an external issuer is configured.
 *
 * The publishable key comes from `GET /config` at runtime rather than from a
 * `NEXT_PUBLIC_` variable. It is a public value — it identifies the
 * application to the issuer and authorises nothing — but keeping it out of the
 * bundle means `NEXT_PUBLIC_API_URL` stays the only thing baked in, and the
 * issuer can be changed without rebuilding the client.
 *
 * In demo mode the server reports `provider: 'local'` and no key, so Clerk is
 * never loaded at all and the built-in email/password screens are used. That
 * is what keeps `npm run seed && npm run dev` working with no accounts
 * anywhere.
 */
import { ClerkProvider, SignIn, SignUp } from '@clerk/nextjs';
import { useEffect, type ReactNode } from 'react';
import { useConfig } from '@/lib/hooks';
import { tokenStore } from '@/lib/api';
import { Wordmark } from '@/components/shell';

export function useAuthMode(): { kind: 'loading' | 'local' | 'oidc'; publishableKey?: string } {
  const { data, isLoading } = useConfig();
  if (isLoading || !data) return { kind: 'loading' };

  const key = data.auth?.publishableKey;
  if (data.auth?.provider === 'oidc' && key) return { kind: 'oidc', publishableKey: key };
  return { kind: 'local' };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const mode = useAuthMode();

  // A token left in storage by an earlier local-auth session can never verify
  // against an external issuer, and sending it produces a confusing JWKS
  // algorithm error rather than a clean 401. Drop it once, on the switch.
  useEffect(() => {
    if (mode.kind === 'oidc') tokenStore.clear();
  }, [mode.kind]);

  // Render children while the configuration is still in flight. Blocking here
  // would put a spinner in front of every page including the public ones.
  if (mode.kind !== 'oidc') return <>{children}</>;

  return (
    <ClerkProvider publishableKey={mode.publishableKey!} afterSignOutUrl="/">
      {children}
    </ClerkProvider>
  );
}

/**
 * The issuer's own sign-in widget, themed to match the rest of the interface.
 *
 * `routing="hash"` keeps the whole flow on `/signin` — the alternative needs a
 * catch-all route per screen, which would mean restructuring the app's routes
 * around the auth vendor.
 */
const appearance = {
  variables: {
    colorBackground: '#131a2a',
    colorInputBackground: '#0e1421',
    colorText: '#e8ecf6',
    colorTextSecondary: '#9aa6c0',
    colorPrimary: '#7c6cf0',
    colorInputText: '#e8ecf6',
    borderRadius: '0.6rem',
  },
} as const;

function IssuerScreen({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-screen flex-col items-center gap-8 px-4 py-16">
      <Wordmark />
      {children}
    </main>
  );
}

export function IssuerSignIn({ next }: { next: string }) {
  return (
    <IssuerScreen>
      <SignIn routing="hash" signUpUrl="/signup" forceRedirectUrl={next} appearance={appearance} />
    </IssuerScreen>
  );
}

export function IssuerSignUp({ next }: { next: string }) {
  return (
    <IssuerScreen>
      {/* New accounts land on onboarding, which collects timezone and
          interests — the profile provisioned on first token carries neutral
          defaults for both. */}
      <SignUp routing="hash" signInUrl="/signin" forceRedirectUrl={next} appearance={appearance} />
    </IssuerScreen>
  );
}
