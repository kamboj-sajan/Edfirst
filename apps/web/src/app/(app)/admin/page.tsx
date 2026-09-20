'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import {
  useAdminJobs, useAdminSettings, useAdminUsers, useConfig, useSaveAdminSettings,
} from '@/lib/hooks';
import { formatDateTime, relativeTime, stageLabel } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import {
  Badge, Button, Callout, Card, CardHeader, Checkbox, EmptyState, Field, LoadingPanel,
  Select, Tab, TabList, TabPanel, Tabs, useToast,
} from '@/components/ui';
import { StatTile } from '@/components/charts';

export default function AdminPage() {
  const { data: config } = useConfig();
  const { data: jobs, isLoading, refetch } = useAdminJobs();
  const { data: settings } = useAdminSettings();
  const { data: users } = useAdminUsers();
  const saveSettings = useSaveAdminSettings();
  const toast = useToast();

  const [tab, setTab] = useState('jobs');
  const [busy, setBusy] = useState(false);

  if (isLoading) return <LoadingPanel label="Loading platform status" />;

  const failed = jobs?.failed ?? [];
  const partial = jobs?.partial ?? [];
  const running = jobs?.running ?? [];

  return (
    <>
      <PageHeader
        title="Platform"
        description="Processing health, moderation settings and accounts."
        actions={<Badge tone={config?.mode === 'demo' ? 'simulated' : 'accent'}>{config?.mode} mode</Badge>}
      />

      <div className="mx-auto max-w-4xl space-y-5 px-5 py-6 sm:px-8">
        <div className="grid gap-3 sm:grid-cols-4">
          <StatTile label="Failed jobs" value={failed.length} tone={failed.length ? 'warn' : 'ink'} />
          <StatTile label="Partly ready" value={partial.length} />
          <StatTile label="In flight" value={running.length} />
          <StatTile label="Accounts" value={users?.length ?? 0} />
        </div>

        <Card>
          <Tabs value={tab} onChange={setTab}>
            <TabList label="Platform sections">
              <Tab value="jobs">Processing</Tab>
              <Tab value="settings">Settings</Tab>
              <Tab value="people">People</Tab>
              <Tab value="ops">Operations</Tab>
            </TabList>

            <div className="p-5">
              <TabPanel value="jobs">
                {!failed.length && !partial.length && !running.length ? (
                  <EmptyState title="Everything has processed" description="Failed and in-flight jobs appear here." />
                ) : (
                  <div className="space-y-5">
                    {([['Failed', failed], ['Partly ready', partial], ['In flight', running]] as const).map(([label, rows]) =>
                      rows.length ? (
                        <section key={label}>
                          <h3 className="mb-2 text-[13px] font-semibold text-[var(--ink)]">{label}</h3>
                          <ul className="space-y-2">
                            {rows.map((job) => {
                              const row = job as Record<string, unknown>;
                              const stage = row.failedStage as { stage?: string; error?: string; retryable?: boolean } | undefined;
                              return (
                                <li key={String(row.jobId)} className="rounded-[var(--radius-control)] border border-[var(--line)] px-4 py-3">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <Link href={`/lectures/${row.lectureId}`} className="text-[13px] font-medium text-[var(--ink)] hover:text-[var(--primary)]">
                                      {String(row.lectureTitle ?? row.lectureId)}
                                    </Link>
                                    <Badge tone={label === 'Failed' ? 'danger' : label === 'Partly ready' ? 'warn' : 'neutral'}>
                                      {stageLabel(String(row.overallStatus))}
                                    </Badge>
                                  </div>
                                  {stage?.error ? (
                                    <p className="mt-1.5 text-[12px] text-[var(--ink-2)]">
                                      <span className="font-medium">{stageLabel(stage.stage ?? '')}:</span> {stage.error}
                                    </p>
                                  ) : null}
                                  <div className="mt-2 flex flex-wrap items-center gap-2">
                                    <Button
                                      size="sm"
                                      variant="secondary"
                                      disabled={stage?.retryable === false}
                                      onClick={async () => {
                                        await api.post(`/v1/admin/jobs/${row.lectureId}/retry`);
                                        toast('Reprocessing started.', 'neutral');
                                        void refetch();
                                      }}
                                    >
                                      Reprocess
                                    </Button>
                                    {stage?.retryable === false ? (
                                      <span className="text-[11px] text-[var(--ink-3)]">
                                        Not retryable — needs a change of input or configuration.
                                      </span>
                                    ) : null}
                                    <span className="text-[11px] text-[var(--ink-3)]">
                                      Updated {relativeTime(String(row.updatedAt))}
                                    </span>
                                  </div>
                                </li>
                              );
                            })}
                          </ul>
                        </section>
                      ) : null)}
                  </div>
                )}
              </TabPanel>

              <TabPanel value="settings">
                {settings ? (
                  <div className="space-y-4">
                    <Field
                      label="Webcam proctoring, platform-wide"
                      hint="A course can narrow this further, never widen it."
                    >
                      {(id) => (
                        <Select
                          id={id}
                          value={settings.settings.proctoringPolicy}
                          onChange={(event) => saveSettings.mutate(
                            { proctoringPolicy: event.target.value },
                            { onSuccess: () => toast('Setting saved.', 'accent') },
                          )}
                        >
                          <option value="disabled">Disabled everywhere</option>
                          <option value="optional">Available, courses decide</option>
                          <option value="required">Required for staked attempts</option>
                        </Select>
                      )}
                    </Field>

                    <Checkbox
                      checked={settings.settings.registrationOpen}
                      onChange={(event) => saveSettings.mutate(
                        { registrationOpen: event.target.checked },
                        { onSuccess: () => toast('Setting saved.', 'accent') },
                      )}
                      label="Allow new sign-ups"
                    />

                    <Callout tone="neutral" title="Proctoring defaults">
                      Recordings are deleted {settings.proctoringDefaults.retentionDays} days after an attempt.
                      Disclosure policy version {settings.proctoringDefaults.policyVersion}. Automated face-presence
                      checks are {settings.proctoringDefaults.visionSignalsEnabled ? 'enabled' : 'disabled'}; either
                      way they only produce signals for a human, never a score.
                    </Callout>

                    <p className="text-[11px] text-[var(--ink-3)]">
                      Last changed {formatDateTime(settings.settings.updatedAt)}
                    </p>
                  </div>
                ) : <LoadingPanel />}
              </TabPanel>

              <TabPanel value="people">
                <ul className="divide-y divide-[var(--line)]">
                  {(users ?? []).map((user) => {
                    const row = user as Record<string, unknown>;
                    return (
                      <li key={String(row.userId)} className="flex flex-wrap items-center justify-between gap-2 py-3">
                        <div>
                          <p className="text-[13px] text-[var(--ink)]">{String(row.displayName)}</p>
                          <p className="text-[11px] text-[var(--ink-3)]">Joined {relativeTime(String(row.createdAt))}</p>
                        </div>
                        <Select
                          aria-label={`Role for ${String(row.displayName)}`}
                          className="w-auto min-w-36 py-1.5 text-[12px]"
                          value={String(row.role)}
                          onChange={async (event) => {
                            await api.patch(`/v1/admin/users/${row.userId}/role`, { role: event.target.value });
                            toast('Role updated.', 'accent');
                          }}
                        >
                          <option value="student">Student</option>
                          <option value="instructor">Instructor</option>
                          <option value="admin">Administrator</option>
                        </Select>
                      </li>
                    );
                  })}
                </ul>
              </TabPanel>

              <TabPanel value="ops">
                <div className="space-y-3">
                  <p className="text-[13px] text-[var(--ink-2)]">
                    These also run on a schedule. Running one by hand is useful after changing configuration.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      loading={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          const result = await api.post<{ sessions: number; objects: number }>('/v1/admin/retention/run');
                          toast(`Retention job: ${result.sessions} sessions, ${result.objects} objects deleted.`, 'accent');
                        } finally { setBusy(false); }
                      }}
                    >
                      Run recording retention now
                    </Button>
                    <Button
                      variant="secondary"
                      loading={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          const result = await api.post<{ snapshots: number }>('/v1/admin/leaderboards/rebuild');
                          toast(`Rebuilt ${result.snapshots} leaderboard snapshots.`, 'accent');
                        } finally { setBusy(false); }
                      }}
                    >
                      Rebuild leaderboards
                    </Button>
                  </div>

                  <Callout tone="neutral" title="Retention">
                    Proctoring recordings are deleted automatically on schedule. Deletion removes the stored media and
                    leaves the consent record and the review decision as an audit trail.
                  </Callout>
                </div>
              </TabPanel>
            </div>
          </Tabs>
        </Card>
      </div>
    </>
  );
}
