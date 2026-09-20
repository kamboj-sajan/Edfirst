/**
 * Notifications, platform administration and operational health.
 */
import { Router } from 'express';
import { adminSettingsSchema, notificationReadSchema, proctoringConfig } from '@edfirst/core';
import { config, publicConfig } from '../config.js';
import {
  body, handler, notFound, param, requireAuth, requireRole, validate,
} from '../middleware.js';
import { repositories } from '../repos/index.js';
import { providers } from '../services/providers.js';
import { runPipeline } from '../services/pipeline.js';
import { deleteExpiredRecordings } from '../services/proctoring.js';
import { rebuildLeaderboards } from '../services/leaderboards.js';

export function notificationRoutes(): Router {
  const router = Router();
  const repos = repositories();

  router.get('/', requireAuth, handler(async (req, res) => {
    const notifications = await repos.listNotifications(req.principal!.userId, 100);
    res.json({ notifications, unread: notifications.filter((n) => !n.read).length });
  }));

  router.post('/read', requireAuth, validate(notificationReadSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof notificationReadSchema>>(req);
    await repos.markNotificationsRead(req.principal!.userId, input.ids);
    res.json({ read: input.ids.length });
  }));

  return router;
}

export function adminRoutes(): Router {
  const router = Router();
  const repos = repositories();

  router.get('/health', handler(async (_req, res) => {
    res.json({
      status: 'ok',
      mode: config.mode,
      providers: providers().mode,
      store: config.store,
      auth: config.auth.provider,
      time: new Date().toISOString(),
    });
  }));

  router.get('/config', handler(async (_req, res) => {
    res.json(publicConfig());
  }));

  /** Failed and in-flight processing jobs. */
  router.get('/jobs', requireAuth, requireRole('admin'), handler(async (_req, res) => {
    const [failed, partial, running] = await Promise.all([
      repos.listJobsByStatus('failed'),
      repos.listJobsByStatus('partially_ready'),
      repos.listJobsByStatus('extracting'),
    ]);
    const decorate = async (jobs: typeof failed) => Promise.all(jobs.map(async (job) => {
      const lecture = await repos.getLecture(job.lectureId);
      return {
        ...job,
        lectureTitle: lecture?.title,
        courseId: job.courseId,
        failedStage: job.stages.find((s) => s.status === 'failed'),
      };
    }));
    res.json({
      failed: await decorate(failed),
      partial: await decorate(partial),
      running: await decorate(running),
    });
  }));

  router.post('/jobs/:lectureId/retry', requireAuth, requireRole('admin'), handler(async (req, res) => {
    const job = await runPipeline(param(req, 'lectureId'));
    res.json({ job });
  }));

  router.get('/settings', requireAuth, requireRole('admin'), handler(async (_req, res) => {
    res.json({
      settings: await repos.getPlatformSettings(),
      proctoringDefaults: {
        retentionDays: proctoringConfig.retentionDays,
        policyVersion: proctoringConfig.policyVersion,
        visionSignalsEnabled: proctoringConfig.enableVisionSignals,
      },
    });
  }));

  router.put('/settings', requireAuth, requireRole('admin'), validate(adminSettingsSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof adminSettingsSchema>>(req);
    const current = await repos.getPlatformSettings();
    const next = { ...current, ...input, updatedAt: new Date().toISOString() };
    await repos.savePlatformSettings(next);
    res.json({ settings: next });
  }));

  router.get('/audit', requireAuth, requireRole('admin'), handler(async (req, res) => {
    const day = String(req.query.day ?? new Date().toISOString().slice(0, 10));
    res.json({ day, events: await repos.listAudit(day) });
  }));

  /** Runs the retention job on demand. It also runs on a schedule. */
  router.post('/retention/run', requireAuth, requireRole('admin'), handler(async (_req, res) => {
    res.json(await deleteExpiredRecordings());
  }));

  router.post('/leaderboards/rebuild', requireAuth, requireRole('admin'), handler(async (_req, res) => {
    const courses = await repos.listPublicCourses();
    res.json({ snapshots: await rebuildLeaderboards(courses.map((c) => c.courseId)) });
  }));

  /** Course moderation overview. */
  router.get('/moderation', requireAuth, requireRole('admin'), handler(async (_req, res) => {
    const pending = await repos.listPeerByStatus('pending');
    res.json({
      pendingExplanations: await Promise.all(pending.map(async (p) => ({
        ...p,
        author: (await repos.getUser(p.userId))?.displayName ?? 'Learner',
      }))),
    });
  }));

  router.get('/users', requireAuth, requireRole('admin'), handler(async (_req, res) => {
    const users = await repos.allUsers(500);
    res.json({
      users: users.map((u) => ({
        userId: u.userId, displayName: u.displayName, role: u.role,
        createdAt: u.createdAt, emailVerified: u.emailVerified,
      })),
    });
  }));

  router.patch('/users/:userId/role', requireAuth, requireRole('admin'), handler(async (req, res) => {
    const role = String((req.body as { role?: string })?.role ?? '');
    if (!['student', 'instructor', 'admin'].includes(role)) throw notFound('Unknown role.');
    const profile = await repos.getUser(param(req, 'userId'));
    if (!profile) throw notFound('That user does not exist.');
    const next = { ...profile, role: role as typeof profile.role, updatedAt: new Date().toISOString() };
    await repos.saveUser(next);
    res.json({ profile: next });
  }));

  return router;
}
