/**
 * Peer explanations.
 *
 * Only approved explanations are ever visible to another learner. Points are
 * awarded once, on approval, and self-voting is rejected.
 */
import { Router } from 'express';
import {
  createPeerExplanationSchema, moderatePeerSchema, newId, peerFeedbackSchema,
  uploadConfig, type PeerExplanation,
} from '@edfirst/core';
import {
  badRequest, body, conflict, forbidden, handler, notFound, param, rateLimit,
  requireAuth, validate,
} from '../middleware.js';
import { repositories } from '../repos/index.js';
import { providers } from '../services/providers.js';
import { requireInstructor, requireLectureRead } from '../services/access.js';
import { award, recordActivity } from '../services/gamification.js';
import { notify } from '../services/notifications.js';

export function peerRoutes(): Router {
  const router = Router();
  const repos = repositories();

  /** Approved explanations for a lecture. Never anything pending or rejected. */
  router.get('/lecture/:lectureId', requireAuth, handler(async (req, res) => {
    const { lecture, course } = await requireLectureRead(req.principal!, param(req, 'lectureId'));
    const all = await repos.listPeer(lecture.lectureId);
    const isInstructor = course.ownerId === req.principal!.userId || req.principal!.role === 'admin';

    const visible = all.filter((p) =>
      p.status === 'approved' || p.userId === req.principal!.userId || isInstructor);

    res.json({
      explanations: await Promise.all(visible.map(async (p) => ({
        ...p,
        // A learner's own submission and approved ones are attributed; others
        // are not identified to peers.
        author: p.status === 'approved' || p.userId === req.principal!.userId || isInstructor
          ? (await repos.getUser(p.userId))?.displayName ?? 'Learner'
          : undefined,
        mine: p.userId === req.principal!.userId,
      }))),
    });
  }));

  router.post('/', requireAuth, rateLimit('upload'), validate(createPeerExplanationSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof createPeerExplanationSchema>>(req);
    const { lecture } = await requireLectureRead(req.principal!, input.lectureId);

    if (input.bytes > uploadConfig.maxPeerVideoBytes) {
      throw badRequest(`Explanations are limited to ${(uploadConfig.maxPeerVideoBytes / 1e6).toFixed(0)} MB.`);
    }

    // Rate limit in substance, not just in requests: one pending submission per
    // topic stops repeated resubmission farming the approval reward.
    const existing = await repos.listPeer(lecture.lectureId);
    if (existing.some((p) => p.userId === req.principal!.userId && p.topic === input.topic && p.status === 'pending')) {
      throw conflict('You already have an explanation for this topic awaiting review.');
    }

    const explanationId = newId('pex');
    const key = `peer/${lecture.courseId}/${lecture.lectureId}/${explanationId}.webm`;
    const explanation: PeerExplanation = {
      explanationId,
      lectureId: lecture.lectureId,
      courseId: lecture.courseId,
      userId: req.principal!.userId,
      topic: input.topic,
      questionId: input.questionId,
      assetKey: key,
      durationSec: input.durationSec,
      status: 'pending',
      helpfulVotes: 0,
      reports: 0,
      createdAt: new Date().toISOString(),
    };
    await repos.savePeer(explanation);

    const upload = await providers().storage.createUploadUrl({
      key, contentType: input.contentType,
      maxBytes: uploadConfig.maxPeerVideoBytes, ttlSec: uploadConfig.signedUrlTtlSec,
    });

    const profile = await repos.getUser(req.principal!.userId);
    if (profile) await recordActivity(profile, 'peer_explanation_submitted');

    res.status(201).json({ explanation, upload });
  }));

  /** Transcribes the recording through the same pipeline the lectures use. */
  router.post('/:explanationId/complete', requireAuth, handler(async (req, res) => {
    const explanation = await repos.findPeer(param(req, 'explanationId'));
    if (!explanation) throw notFound('That explanation does not exist.');
    if (explanation.userId !== req.principal!.userId) throw forbidden('That explanation belongs to someone else.');

    let transcript: string | undefined;
    try {
      const result = await providers().transcription.transcribe({
        key: explanation.assetKey!, languageCode: 'en',
        durationHintSec: explanation.durationSec,
      });
      transcript = result.segments.map((s) => s.text).join(' ');
    } catch {
      // No transcript is not a failure: an instructor can still watch it.
      transcript = undefined;
    }

    const next = { ...explanation, transcript };
    await repos.savePeer(next);

    const course = await repos.getCourse(explanation.courseId);
    if (course) {
      await notify(course.ownerId, {
        kind: 'moderation',
        title: 'A peer explanation is waiting for review',
        body: `Topic: ${explanation.topic}`,
        href: `/instructor/moderation`,
      });
    }
    res.json({ explanation: next, transcribed: !!transcript });
  }));

  router.get('/moderation/queue', requireAuth, handler(async (req, res) => {
    const courseId = String(req.query.courseId ?? '');
    if (!courseId) throw badRequest('Choose a course.');
    await requireInstructor(req.principal!, courseId);

    const pending = (await repos.listPeerByStatus('pending'))
      .filter((p) => p.courseId === courseId);

    res.json({
      explanations: await Promise.all(pending.map(async (p) => ({
        ...p,
        author: (await repos.getUser(p.userId))?.displayName ?? 'Learner',
        playbackUrl: p.assetKey
          ? (await providers().storage.createDownloadUrl(p.assetKey, uploadConfig.signedUrlTtlSec)).url
          : undefined,
      }))),
    });
  }));

  router.post('/:explanationId/moderate', requireAuth, validate(moderatePeerSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof moderatePeerSchema>>(req);
    const explanation = await repos.findPeer(param(req, 'explanationId'));
    if (!explanation) throw notFound('That explanation does not exist.');
    await requireInstructor(req.principal!, explanation.courseId);
    if (explanation.status !== 'pending') throw conflict('That explanation has already been reviewed.');

    const next: PeerExplanation = {
      ...explanation,
      status: input.status,
      reviewerId: req.principal!.userId,
      reviewFeedback: input.feedback,
      reviewedAt: new Date().toISOString(),
    };
    await repos.savePeer(next);

    let pointsAwarded = 0;
    if (input.status === 'approved') {
      const author = await repos.getUser(explanation.userId);
      if (author) {
        // Keyed on the submission, so re-approving cannot award twice.
        pointsAwarded = await award(author, {
          rule: 'peer_explanation_approved',
          courseId: explanation.courseId,
          lectureId: explanation.lectureId,
          submissionId: explanation.explanationId,
        });
        const { grant } = await import('../services/gamification.js');
        await grant(author, 'first_approved_explanation', 'First explanation approved', 'Your explanation is now visible to other learners.');
      }
    }

    await notify(explanation.userId, {
      kind: 'moderation',
      title: input.status === 'approved' ? 'Your explanation was approved' : 'Your explanation was not approved',
      body: input.feedback ?? (input.status === 'approved' ? 'It is now visible to other learners.' : 'See the reviewer’s note.'),
      href: `/lectures/${explanation.lectureId}?tab=discussion`,
    });

    res.json({ explanation: next, pointsAwarded });
  }));

  router.post('/:explanationId/feedback', requireAuth, validate(peerFeedbackSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof peerFeedbackSchema>>(req);
    const explanation = await repos.findPeer(param(req, 'explanationId'));
    if (!explanation) throw notFound('That explanation does not exist.');
    if (explanation.status !== 'approved') throw forbidden('That explanation is not published.');
    if (explanation.userId === req.principal!.userId) throw forbidden('You cannot vote on your own explanation.');

    const first = await repos.recordPeerVote(explanation.explanationId, req.principal!.userId, input.report ? 'report' : 'helpful');
    if (!first) throw conflict('You have already given feedback on this explanation.');

    const next: PeerExplanation = {
      ...explanation,
      helpfulVotes: explanation.helpfulVotes + (input.helpful ? 1 : 0),
      reports: explanation.reports + (input.report ? 1 : 0),
    };
    await repos.savePeer(next);

    if (next.reports >= 3) {
      const course = await repos.getCourse(explanation.courseId);
      if (course) {
        await notify(course.ownerId, {
          kind: 'moderation',
          title: 'A published explanation has been reported',
          body: `“${explanation.topic}” has ${next.reports} reports.`,
          href: '/instructor/moderation',
        });
      }
    }
    res.json({ helpfulVotes: next.helpfulVotes, reports: next.reports });
  }));

  router.get('/:explanationId/playback', requireAuth, handler(async (req, res) => {
    const explanation = await repos.findPeer(param(req, 'explanationId'));
    if (!explanation?.assetKey) throw notFound('That explanation does not exist.');
    const course = await repos.getCourse(explanation.courseId);
    const isOwner = explanation.userId === req.principal!.userId;
    const isInstructor = course?.ownerId === req.principal!.userId || req.principal!.role === 'admin';
    if (explanation.status !== 'approved' && !isOwner && !isInstructor) {
      throw notFound('That explanation does not exist.');
    }
    const url = await providers().storage.createDownloadUrl(explanation.assetKey, uploadConfig.signedUrlTtlSec);
    res.json({ url: url.url, expiresAt: url.expiresAt });
  }));

  return router;
}
