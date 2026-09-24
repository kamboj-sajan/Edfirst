/**
 * Webcam proctoring.
 *
 * The rules this module enforces, in order of importance:
 *  1. No recording exists without a stored consent record. The upload URL is
 *     refused until consent is granted.
 *  2. Signals flag an attempt for human review. They never change a score.
 *  3. Recordings are readable only by the course's instructors and by
 *     administrators, and are deleted on a fixed retention schedule.
 *  4. Proctoring data never enters tutor context, course analytics or logs.
 */
import type {
  IntegritySignal, Principal, ProctoringPolicy, ProctoringSession,
} from '@edfirst/core';
import { newId, proctoringConfig, proctoringDisclosure, uploadConfig } from '@edfirst/core';
import { badRequest, forbidden, notFound } from '../middleware.js';
import { logger } from '../logger.js';
import { repositories } from '../repos/index.js';
import { providers } from './providers.js';
import { requireInstructor } from './access.js';
import { notify } from './notifications.js';

/** The narrower of the platform setting and the course setting wins. */
export async function effectivePolicy(coursePolicy: ProctoringPolicy): Promise<ProctoringPolicy> {
  const platform = (await repositories().getPlatformSettings()).proctoringPolicy
    ?? proctoringConfig.platformPolicy;
  if (platform === 'disabled' || coursePolicy === 'disabled') return 'disabled';
  if (platform === 'required' || coursePolicy === 'required') return 'required';
  return 'optional';
}

export function disclosure(): { text: string; retentionDays: number; policyVersion: string } {
  return {
    text: proctoringDisclosure(proctoringConfig.retentionDays),
    retentionDays: proctoringConfig.retentionDays,
    policyVersion: proctoringConfig.policyVersion,
  };
}

export async function startSession(input: {
  principal: Principal; courseId: string; lectureId: string; attemptId: string;
}): Promise<ProctoringSession> {
  const session: ProctoringSession = {
    sessionId: newId('prc'),
    attemptId: input.attemptId,
    userId: input.principal.userId,
    courseId: input.courseId,
    lectureId: input.lectureId,
    status: 'consent_pending',
    recordingKeys: [],
    frameKeys: [],
    signals: [],
    flagged: false,
    startedAt: new Date().toISOString(),
    deleteAfter: new Date(Date.now() + proctoringConfig.retentionDays * 86_400_000).toISOString(),
    simulated: providers().mode === 'demo',
  };
  await repositories().saveProctoring(session);
  return session;
}

export async function grantConsent(
  principal: Principal, sessionId: string, deviceCheckPassed: boolean, policyVersion: string,
): Promise<ProctoringSession> {
  const repos = repositories();
  const session = await repos.getProctoring(sessionId);
  if (!session) throw notFound('That proctoring session does not exist.');
  if (session.userId !== principal.userId) throw forbidden('That proctoring session belongs to someone else.');
  if (session.consent) return session;

  const info = disclosure();
  const next: ProctoringSession = {
    ...session,
    consent: {
      grantedAt: new Date().toISOString(),
      policyVersion,
      retentionDays: info.retentionDays,
      // Stored verbatim so it is always possible to show what was agreed to.
      disclosure: info.text,
    },
    status: deviceCheckPassed ? 'recording' : 'device_check',
  };
  await repos.saveProctoring(next);
  logger.info('proctoring consent recorded', {
    sessionId, userId: principal.userId, policyVersion, deviceCheckPassed,
  });
  return next;
}

/** Refuses to issue an upload URL until consent exists. */
export async function recordingUploadUrl(input: {
  principal: Principal; sessionId: string; kind: 'segment' | 'frame'; contentType: string; sequence: number;
}): Promise<{ url: string; key: string; expiresAt: string }> {
  const repos = repositories();
  const session = await repos.getProctoring(input.sessionId);
  if (!session) throw notFound('That proctoring session does not exist.');
  if (session.userId !== input.principal.userId) throw forbidden('That proctoring session belongs to someone else.');
  if (!session.consent) throw forbidden('Recording cannot start before consent is granted.');
  if (session.status === 'deleted') throw badRequest('This recording has already been deleted under the retention policy.');

  const key = `proctoring/${session.courseId}/${session.sessionId}/${input.kind}-${String(input.sequence).padStart(5, '0')}`;
  const signed = await providers().storage.createUploadUrl({
    key,
    contentType: input.contentType,
    maxBytes: 50 * 1024 * 1024,
    ttlSec: uploadConfig.signedUrlTtlSec,
  });

  await repos.saveProctoring({
    ...session,
    status: 'recording',
    recordingKeys: input.kind === 'segment' ? [...session.recordingKeys, key] : session.recordingKeys,
    frameKeys: input.kind === 'frame' ? [...session.frameKeys, key] : session.frameKeys,
  });

  return { url: signed.url, key, expiresAt: signed.expiresAt };
}

/**
 * Records client-observed signals and decides whether the attempt is flagged.
 * Flagging routes the attempt to an instructor; it never alters the score.
 */
export async function addSignals(
  principal: Principal, sessionId: string, signals: Omit<IntegritySignal, 'source'>[],
): Promise<ProctoringSession> {
  const repos = repositories();
  const session = await repos.getProctoring(sessionId);
  if (!session) throw notFound('That proctoring session does not exist.');
  if (session.userId !== principal.userId) throw forbidden('That proctoring session belongs to someone else.');

  const merged: IntegritySignal[] = [
    ...session.signals,
    ...signals.map((s) => ({ ...s, source: 'client' as const })),
  ];

  const next: ProctoringSession = { ...session, signals: merged, flagged: shouldFlag(merged) };
  await repos.saveProctoring(next);

  if (next.flagged && !session.flagged) {
    const attempt = await repos.findAttempt(session.attemptId);
    if (attempt) await repos.saveAttempt({ ...attempt, flagged: true, reviewState: 'pending' });
  }
  return next;
}

export function shouldFlag(signals: IntegritySignal[]): boolean {
  const noFaceMs = signals
    .filter((s) => s.type === 'no_face')
    .reduce((sum, s) => sum + (s.durationMs ?? 0), 0);
  const tabSwitches = signals.filter((s) => s.type === 'tab_switch').length;
  const multipleFaces = signals.some((s) => s.type === 'multiple_faces');
  const cameraLost = signals.some((s) => s.type === 'camera_lost' || s.type === 'permission_revoked');

  return (
    noFaceMs >= proctoringConfig.noFaceFlagMs ||
    tabSwitches >= proctoringConfig.tabSwitchFlagCount ||
    multipleFaces ||
    cameraLost
  );
}

/** Optional vision pass over captured frames. Signals only, never a verdict. */
export async function analyzeFrames(sessionId: string): Promise<ProctoringSession | undefined> {
  if (!proctoringConfig.enableVisionSignals) return undefined;
  const repos = repositories();
  const session = await repos.getProctoring(sessionId);
  if (!session?.consent) return undefined;

  const p = providers();
  const signals: IntegritySignal[] = [...session.signals];
  for (const [index, key] of session.frameKeys.entries()) {
    try {
      const result = await p.faceSignals.analyzeFrame({ imageKey: key });
      const atMs = index * proctoringConfig.frameIntervalMs;
      if (result.faceCount === 0) {
        signals.push({ type: 'no_face', atMs, durationMs: proctoringConfig.frameIntervalMs, source: 'vision', confidence: result.confidence });
      } else if (result.faceCount > 1) {
        signals.push({ type: 'multiple_faces', atMs, detail: `${result.faceCount} faces`, source: 'vision', confidence: result.confidence });
      }
    } catch (error) {
      logger.warn('frame analysis failed', { sessionId, reason: (error as Error).message });
    }
  }

  const next = { ...session, signals, flagged: shouldFlag(signals) };
  await repos.saveProctoring(next);
  return next;
}

export async function endSession(sessionId: string): Promise<void> {
  const repos = repositories();
  const session = await repos.getProctoring(sessionId);
  if (!session) return;
  await repos.saveProctoring({ ...session, status: 'completed', endedAt: new Date().toISOString() });
}

export async function review(
  principal: Principal, sessionId: string, outcome: 'no_concern' | 'concern' | 'inconclusive', note?: string,
): Promise<ProctoringSession> {
  const repos = repositories();
  const session = await repos.getProctoring(sessionId);
  if (!session) throw notFound('That proctoring session does not exist.');

  const next: ProctoringSession = {
    ...session,
    reviewedBy: principal.userId,
    reviewOutcome: outcome,
    reviewNote: note,
    reviewedAt: new Date().toISOString(),
  };
  await repos.saveProctoring(next);

  // The attempt's score is untouched; only its review state changes.
  const attempt = await repos.findAttempt(session.attemptId);
  if (attempt) await repos.saveAttempt({ ...attempt, reviewState: 'reviewed' });

  logger.info('proctoring session reviewed', { sessionId, reviewerId: principal.userId, outcome });
  return next;
}

/**
 * Retention. Deletes the stored media and empties the key lists, leaving the
 * consent record and the review outcome as an audit trail.
 */
export async function deleteExpiredRecordings(now = new Date()): Promise<{ sessions: number; objects: number }> {
  const repos = repositories();
  const p = providers();
  const due = await repos.listProctoringDueForDeletion(now.toISOString());

  let objects = 0;
  for (const session of due) {
    if (session.status === 'deleted') continue;
    for (const key of [...session.recordingKeys, ...session.frameKeys]) {
      await p.storage.delete(key);
      objects += 1;
    }
    await repos.saveProctoring({
      ...session,
      recordingKeys: [], frameKeys: [], status: 'deleted', deletedAt: now.toISOString(),
    });
    logger.info('proctoring recording deleted under retention policy', {
      sessionId: session.sessionId, retentionDays: session.consent?.retentionDays,
    });
  }
  return { sessions: due.length, objects };
}

/* ----------------------------------------------------- live observation */

/**
 * The instructor's near-live view of an attempt in progress.
 *
 * "Live" here is honest about itself: frames arrive every
 * `frameIntervalMs` and segments every `segmentSeconds`, so this is a short
 * delay behind, not real time. Calling it live without saying so would set an
 * expectation the pipeline cannot meet — an instructor who believes they are
 * watching in real time will read a twenty-second-old still as the present.
 *
 * Nothing new is captured for this. It reads the media the session is already
 * uploading for later review, so switching live observation on adds no extra
 * recording and no extra retention.
 */
export async function liveView(
  principal: Principal, sessionId: string,
): Promise<{
  live: boolean;
  status: ProctoringSession['status'];
  delaySeconds: number;
  startedAt: string;
  lastFrameAt?: string;
  latestFrame?: string;
  recentSegments: string[];
  signals: IntegritySignal[];
  flagged: boolean;
  simulated?: boolean;
}> {
  // Off by default, and a 404 rather than a 403 — a caller who may not use a
  // feature learns nothing about whether the session exists.
  if (!proctoringConfig.enableLiveObservation) {
    throw notFound('Live observation is not enabled on this platform.');
  }

  const repos = repositories();
  const session = await repos.getProctoring(sessionId);
  if (!session) throw notFound('That proctoring session does not exist.');

  await requireInstructor(principal, session.courseId);

  // A student who withheld consent is not recorded and is not watchable. The
  // upload path already refuses without consent; this says so plainly rather
  // than returning an empty view that looks like a technical fault.
  if (!session.consent) {
    throw notFound('That attempt is not being recorded.');
  }

  const storage = providers().storage;
  const sign = (key: string) => storage.createDownloadUrl(key, uploadConfig.signedUrlTtlSec)
    .then((r) => r.url);

  const latestFrameKey = session.frameKeys[session.frameKeys.length - 1];
  // Two segments is roughly a minute of context at the default cadence —
  // enough to see what just happened without handing over the whole session.
  const recentKeys = session.recordingKeys.slice(-2);

  return {
    live: session.status === 'recording',
    status: session.status,
    delaySeconds: Math.round(proctoringConfig.frameIntervalMs / 1000),
    startedAt: session.startedAt,
    ...(latestFrameKey ? { latestFrame: await sign(latestFrameKey) } : {}),
    recentSegments: await Promise.all(recentKeys.map(sign)),
    signals: session.signals,
    flagged: session.flagged,
    ...(session.simulated !== undefined ? { simulated: session.simulated } : {}),
  };
}

/**
 * Tells the course's instructor that a qualifying attempt has started.
 *
 * Only qualifying attempts, because those are the ones where watching can
 * change an outcome. Notifying on every practice attempt turns the signal into
 * noise, and an instructor who learns to ignore a notification is worse than
 * one who never received it.
 *
 * The notification carries a link to the authenticated review page, never a
 * token that grants access by itself. An emailed capability URL for a webcam
 * feed outlives the message it arrived in — forwarded, archived, synced — and
 * would bypass the course entitlement check entirely.
 */
export async function announceQualifyingAttempt(sessionId: string): Promise<void> {
  if (!proctoringConfig.enableLiveObservation) return;

  const repos = repositories();
  const session = await repos.getProctoring(sessionId);
  if (!session?.consent || !session.attemptId) return;

  const attempt = await repos.getAttempt(session.userId, session.attemptId);
  if (attempt?.mode !== 'qualifying') return;

  const course = await repos.getCourse(session.courseId);
  if (!course) return;

  const student = await repos.getUser(session.userId);

  await notify(course.ownerId, {
    kind: 'system',
    title: 'A proctored attempt has started',
    body: `${student?.displayName ?? 'A student'} started a qualifying attempt in ${course.title}. `
      + 'You can watch it in progress, a short delay behind live.',
    href: `/instructor/proctoring/${session.sessionId}/live`,
    alsoPush: true,
  });
}
