/**
 * The AI tutor.
 */
import { Router } from 'express';
import { tutorMessageSchema } from '@edfirst/core';
import { body, handler, notFound, param, rateLimit, requireAuth, validate } from '../middleware.js';
import { repositories } from '../repos/index.js';
import { requireCourseRead, requireLectureRead } from '../services/access.js';
import { ask, suggestQuestions } from '../services/tutor.js';

export function tutorRoutes(): Router {
  const router = Router();
  const repos = repositories();

  router.post('/ask', requireAuth, rateLimit('tutor'), validate(tutorMessageSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof tutorMessageSchema>>(req);
    // Entitlement is checked here, and again inside retrieval's access filter.
    await requireCourseRead(req.principal!, input.courseId);
    if (input.lectureId) await requireLectureRead(req.principal!, input.lectureId);

    const profile = await repos.getUser(req.principal!.userId);
    if (!profile) throw notFound('Your profile could not be loaded.');

    const result = await ask({
      principal: req.principal!,
      profile,
      courseId: input.courseId,
      lectureId: input.lectureId,
      conversationId: input.conversationId,
      question: input.message,
      language: input.language,
    });
    res.json(result);
  }));

  router.get('/suggestions', requireAuth, handler(async (req, res) => {
    const lectureId = req.query.lectureId ? String(req.query.lectureId) : undefined;
    if (lectureId) await requireLectureRead(req.principal!, lectureId);
    res.json({ suggestions: await suggestQuestions(lectureId) });
  }));

  router.get('/conversations', requireAuth, handler(async (req, res) => {
    res.json({ conversations: await repos.listConversations(req.principal!.userId) });
  }));

  router.get('/conversations/:conversationId', requireAuth, handler(async (req, res) => {
    const conversation = await repos.getConversation(req.principal!.userId, param(req, 'conversationId'));
    if (!conversation) throw notFound('That conversation does not exist.');
    const messages = await repos.listMessages(conversation.conversationId);
    res.json({
      conversation,
      // Embeddings are an implementation detail of retrieval and confusion
      // detection; they are not part of the conversation.
      messages: messages.map((m) => ({ ...m, embedding: undefined })),
    });
  }));

  return router;
}
