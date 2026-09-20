import type { ReactNode } from 'react';
import { AppShell, ModeBanner } from '@/components/shell';

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <AppShell>
      <ModeBanner />
      {children}
    </AppShell>
  );
}
