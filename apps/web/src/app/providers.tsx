'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { ApiError } from '@/lib/api';
import { ToastProvider } from '@/components/ui';
import { AuthProvider } from '@/components/auth-provider';

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        // Retrying an authorization failure just delays the redirect.
        retry: (failureCount, error) =>
          error instanceof ApiError && (error.status === 401 || error.status === 403 || error.status === 404)
            ? false
            : failureCount < 2,
      },
    },
  }));

  return (
    <QueryClientProvider client={client}>
      {/* Inside the query client: it reads `GET /config` to decide whether an
          external issuer is configured before mounting anything for it. */}
      <AuthProvider>
        <ToastProvider>{children}</ToastProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}
