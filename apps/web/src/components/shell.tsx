'use client';

/**
 * The signed-in application shell: navigation, mode banner, theme toggle.
 *
 * Every navigation item leads to a screen that works. Instructor and
 * administrator sections appear only for the roles that can use them.
 */
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { useConfig, useMe, useNotifications, useSignOut } from '@/lib/hooks';
import { Badge, Button, LoadingPanel, cx } from './ui';

interface NavItem { href: string; label: string; icon: ReactNode; roles?: ('student' | 'instructor' | 'admin')[] }

const icon = (path: string) => (
  <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d={path} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const NAV: { section: string; items: NavItem[] }[] = [
  {
    section: 'Learn',
    items: [
      { href: '/dashboard', label: 'Dashboard', icon: icon('M3 10.5 10 4l7 6.5M5 9.5V16h10V9.5') },
      { href: '/courses', label: 'Courses', icon: icon('M4 5h5a2 2 0 0 1 2 2v9a2 2 0 0 0-2-2H4V5ZM16 5h-5a2 2 0 0 0-2 2v9a2 2 0 0 1 2-2h5V5Z') },
      { href: '/tutor', label: 'Tutor', icon: icon('M4 5h12v8H9l-4 3v-3H4V5Z') },
      { href: '/goals', label: 'Commitments', icon: icon('M10 3v14M5 7l5-4 5 4M6 17h8') },
      { href: '/leaderboard', label: 'Leaderboard', icon: icon('M5 16V9m5 7V4m5 12v-5') },
    ],
  },
  {
    section: 'Teach',
    items: [
      { href: '/instructor/analytics', label: 'Analytics', icon: icon('M4 16V8m4 8V5m4 11v-6m4 6V7'), roles: ['instructor', 'admin'] },
      { href: '/instructor/insights', label: 'Insights', icon: icon('M10 3a5 5 0 0 0-3 9v2h6v-2a5 5 0 0 0-3-9ZM8 17h4'), roles: ['instructor', 'admin'] },
      { href: '/instructor/moderation', label: 'Explanations', icon: icon('M4 5h12v9H8l-4 3V5Z'), roles: ['instructor', 'admin'] },
      { href: '/instructor/proctoring', label: 'Integrity review', icon: icon('M10 3 4 5.5V10c0 3.5 2.5 6 6 7 3.5-1 6-3.5 6-7V5.5L10 3Z'), roles: ['instructor', 'admin'] },
    ],
  },
  {
    section: 'Operate',
    items: [
      { href: '/admin', label: 'Platform', icon: icon('M10 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM10 3v2m0 10v2m7-7h-2M5 10H3m11.5-4.5-1.5 1.5m-6 6-1.5 1.5m0-9 1.5 1.5m6 6 1.5 1.5'), roles: ['admin'] },
    ],
  },
];

function ThemeToggle() {
  const [theme, setTheme] = useState<'light' | 'dark' | 'system'>('system');

  useEffect(() => {
    try {
      const saved = localStorage.getItem('edfirst.theme');
      if (saved === 'light' || saved === 'dark') setTheme(saved);
    } catch { /* storage unavailable */ }
  }, []);

  const apply = (next: 'light' | 'dark' | 'system') => {
    setTheme(next);
    try {
      if (next === 'system') {
        localStorage.removeItem('edfirst.theme');
        document.documentElement.removeAttribute('data-theme');
      } else {
        localStorage.setItem('edfirst.theme', next);
        document.documentElement.setAttribute('data-theme', next);
      }
    } catch { /* storage unavailable */ }
  };

  const next = theme === 'dark' ? 'light' : theme === 'light' ? 'system' : 'dark';
  const label = { light: 'Light', dark: 'Dark', system: 'System' }[theme];

  return (
    <button
      type="button"
      onClick={() => apply(next)}
      className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[12px] text-[var(--nav-ink-muted)] hover:bg-white/5 hover:text-[var(--nav-ink)]"
      aria-label={`Theme: ${label}. Switch to ${next}.`}
    >
      <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        {theme === 'dark'
          ? <path d="M16 11.5A6.5 6.5 0 0 1 8.5 4a6.5 6.5 0 1 0 7.5 7.5Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
          : <><circle cx="10" cy="10" r="3.5" stroke="currentColor" strokeWidth="1.4" /><path d="M10 2.5v1.8M10 15.7v1.8M17.5 10h-1.8M4.3 10H2.5m12.1-5.3-1.3 1.3M6.9 13.1l-1.3 1.3m0-9.7 1.3 1.3m6.2 6.2 1.3 1.3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></>}
      </svg>
      {label}
    </button>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);

  const { data: config } = useConfig();
  const { data: me, isLoading, isError } = useMe();
  const { data: notifications } = useNotifications();
  const signOut = useSignOut();

  useEffect(() => {
    if (isError) router.replace(`/signin?next=${encodeURIComponent(pathname)}`);
  }, [isError, router, pathname]);

  useEffect(() => { setMenuOpen(false); }, [pathname]);

  if (isLoading) return <LoadingPanel label="Loading EdFirst" />;
  if (!me) return <LoadingPanel label="Redirecting to sign in" />;

  const role = me.profile.role;
  const sections = NAV
    .map((section) => ({ ...section, items: section.items.filter((i) => !i.roles || i.roles.includes(role)) }))
    .filter((section) => section.items.length);

  const unread = notifications?.unread ?? 0;

  const navigation = (
    <nav aria-label="Main" className="flex flex-col gap-5">
      {sections.map((section) => (
        <div key={section.section}>
          <p className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--nav-ink-muted)]">
            {section.section}
          </p>
          <ul className="space-y-0.5">
            {section.items.map((item) => {
              const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={cx(
                      'flex items-center gap-2.5 rounded-[var(--radius-control)] px-3 py-2 text-[13px] transition-colors',
                      active
                        ? 'bg-white/10 font-medium text-[var(--nav-ink)]'
                        : 'text-[var(--nav-ink-muted)] hover:bg-white/5 hover:text-[var(--nav-ink)]',
                    )}
                  >
                    <span className="shrink-0">{item.icon}</span>
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );

  return (
    <div className="flex min-h-dvh flex-col lg:flex-row">
      {/* Mobile bar */}
      <header className="sticky top-0 z-30 flex items-center gap-3 bg-[var(--nav)] px-4 py-3 lg:hidden">
        <button
          type="button"
          onClick={() => setMenuOpen((open) => !open)}
          aria-expanded={menuOpen}
          aria-controls="mobile-nav"
          className="rounded-md p-1.5 text-[var(--nav-ink)] hover:bg-white/10"
          aria-label="Menu"
        >
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path d="M3 5.5h14M3 10h14M3 14.5h14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
        <Link href="/dashboard" className="flex items-center gap-2 text-[var(--nav-ink)]">
          <Wordmark />
        </Link>
        <div className="ml-auto flex items-center gap-1">
          <NotificationBell unread={unread} />
        </div>
      </header>

      {menuOpen ? (
        <div id="mobile-nav" className="border-b border-white/10 bg-[var(--nav)] px-3 py-4 lg:hidden">
          {navigation}
          <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-3">
            <ThemeToggle />
            <Button size="sm" variant="ghost" onClick={() => signOut.mutate()} className="text-[var(--nav-ink-muted)]">
              Sign out
            </Button>
          </div>
        </div>
      ) : null}

      {/* Desktop sidebar */}
      <aside className="hidden w-60 shrink-0 flex-col bg-[var(--nav)] px-3 py-5 lg:flex">
        <Link href="/dashboard" className="mb-6 flex items-center gap-2 px-2 text-[var(--nav-ink)]">
          <Wordmark />
        </Link>
        {navigation}

        <div className="mt-auto space-y-3 pt-6">
          {config?.mode === 'demo' ? (
            <div className="rounded-[var(--radius-control)] border border-dashed border-white/20 px-3 py-2.5">
              <p className="text-[11px] font-semibold text-[var(--nav-ink)]">Demo mode</p>
              <p className="mt-1 text-[11px] leading-relaxed text-[var(--nav-ink-muted)]">
                AI answers and blockchain transactions here are simulated, and labelled wherever they appear.
              </p>
            </div>
          ) : null}

          <div className="flex items-center justify-between px-1">
            <ThemeToggle />
            <NotificationBell unread={unread} />
          </div>

          <div className="flex items-center gap-2.5 rounded-[var(--radius-control)] px-2 py-2 hover:bg-white/5">
            <Link href="/profile" className="flex min-w-0 flex-1 items-center gap-2.5">
              <span
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--primary)] text-[12px] font-semibold text-white"
                aria-hidden="true"
              >
                {me.profile.displayName.slice(0, 1).toUpperCase()}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-[12px] font-medium text-[var(--nav-ink)]">
                  {me.profile.displayName}
                </span>
                <span className="block text-[11px] capitalize text-[var(--nav-ink-muted)]">{role}</span>
              </span>
            </Link>
            <button
              type="button"
              onClick={() => signOut.mutate()}
              aria-label="Sign out"
              className="rounded-md p-1.5 text-[var(--nav-ink-muted)] hover:bg-white/10 hover:text-[var(--nav-ink)]"
            >
              <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path d="M8 17H4.5A1.5 1.5 0 0 1 3 15.5v-11A1.5 1.5 0 0 1 4.5 3H8m4.5 10.5L16 10l-3.5-3.5M16 10H8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
        </div>
      </aside>

      <main id="main" className="min-w-0 flex-1">
        {children}
      </main>
    </div>
  );
}

function NotificationBell({ unread }: { unread: number }) {
  return (
    <Link
      href="/notifications"
      className="relative rounded-md p-1.5 text-[var(--nav-ink-muted)] hover:bg-white/10 hover:text-[var(--nav-ink)]"
      aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
    >
      <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M10 3a4.5 4.5 0 0 0-4.5 4.5c0 3-1 4.5-1.5 5h12c-.5-.5-1.5-2-1.5-5A4.5 4.5 0 0 0 10 3ZM8.5 15a1.5 1.5 0 0 0 3 0" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {unread > 0 ? (
        <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--primary)] px-1 text-[9px] font-semibold text-white">
          {unread > 9 ? '9+' : unread}
        </span>
      ) : null}
    </Link>
  );
}

export function Wordmark({ dark }: { dark?: boolean }) {
  return (
    <span className="flex items-center gap-2">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2" y="3" width="20" height="18" rx="4" fill="var(--primary)" />
        <path d="M7.5 9.5h9M7.5 13h6" stroke="white" strokeWidth="1.8" strokeLinecap="round" />
        <circle cx="16.5" cy="15.5" r="2.4" fill="var(--accent)" stroke="var(--primary)" strokeWidth="1.2" />
      </svg>
      <span className={cx('text-[15px] font-semibold tracking-tight', dark && 'text-[var(--ink)]')}>
        EdFirst
      </span>
    </span>
  );
}

/** Small page header used across screens. */
export function PageHeader({
  title, description, actions, breadcrumb,
}: { title: string; description?: ReactNode; actions?: ReactNode; breadcrumb?: ReactNode }) {
  return (
    <div className="border-b border-[var(--line)] bg-[var(--surface)] px-5 py-5 sm:px-8">
      {breadcrumb ? <div className="mb-2 text-[12px] text-[var(--ink-3)]">{breadcrumb}</div> : null}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-[var(--ink)]">{title}</h1>
          {description ? (
            <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-[var(--ink-3)]">{description}</p>
          ) : null}
        </div>
        {actions ? <div className="flex shrink-0 flex-wrap gap-2">{actions}</div> : null}
      </div>
    </div>
  );
}

export function ModeBanner() {
  const { data: config } = useConfig();
  if (config?.mode !== 'demo') return null;
  return (
    <div className="border-b border-dashed border-[var(--line-strong)] bg-[var(--surface-2)] px-5 py-2 text-[12px] text-[var(--ink-2)] sm:px-8">
      <span className="font-medium">Demo mode.</span>{' '}
      Content is generated from the sample material by a local, deterministic generator, and staking is simulated.
      Nothing here reaches a cloud service or a blockchain.{' '}
      <Badge tone="simulated">Simulated</Badge>
    </div>
  );
}
