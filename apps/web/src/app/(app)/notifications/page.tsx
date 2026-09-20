'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { useMarkNotificationsRead, useNotifications } from '@/lib/hooks';
import { relativeTime } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import { Badge, Button, Card, EmptyState, LoadingPanel, cx } from '@/components/ui';

const KIND_TONE = {
  streak_reminder: 'accent', goal_deadline: 'warn', processing: 'neutral',
  moderation: 'primary', insight: 'primary', system: 'neutral',
} as const;

export default function NotificationsPage() {
  const { data, isLoading } = useNotifications();
  const markRead = useMarkNotificationsRead();

  const unreadIds = (data?.notifications ?? []).filter((n) => !n.read).map((n) => n.notificationId);

  // Opening this screen is what marks them read.
  useEffect(() => {
    if (unreadIds.length) markRead.mutate(unreadIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.notifications?.length]);

  if (isLoading) return <LoadingPanel />;

  return (
    <>
      <PageHeader
        title="Notifications"
        actions={unreadIds.length ? (
          <Button variant="secondary" onClick={() => markRead.mutate(unreadIds)}>Mark all read</Button>
        ) : undefined}
      />

      <div className="mx-auto max-w-2xl px-5 py-6 sm:px-8">
        {!data?.notifications.length ? (
          <Card><EmptyState title="Nothing yet" description="Reminders, processing updates and moderation decisions appear here." /></Card>
        ) : (
          <Card>
            <ul className="divide-y divide-[var(--line)]">
              {data.notifications.map((notification) => {
                const body = (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-[13px] font-medium text-[var(--ink)]">{notification.title}</p>
                      <Badge tone={KIND_TONE[notification.kind] ?? 'neutral'}>
                        {notification.kind.replace('_', ' ')}
                      </Badge>
                      {!notification.read ? <span className="h-1.5 w-1.5 rounded-full bg-[var(--primary)]" aria-label="Unread" /> : null}
                    </div>
                    <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--ink-2)]">{notification.body}</p>
                    <p className="mt-1 text-[11px] text-[var(--ink-3)]">{relativeTime(notification.createdAt)}</p>
                  </>
                );
                return (
                  <li key={notification.notificationId} className={cx(!notification.read && 'bg-[var(--surface-2)]')}>
                    {notification.href ? (
                      <Link href={notification.href} className="block px-5 py-3.5 hover:bg-[var(--surface-2)]">{body}</Link>
                    ) : (
                      <div className="px-5 py-3.5">{body}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
      </div>
    </>
  );
}
