/**
 * Translation and narrated audio.
 */
import { Router } from 'express';
import { audioSchema, languages, translateSchema } from '@edfirst/core';
import { body, handler, rateLimit, requireAuth, validate } from '../middleware.js';
import { requireLectureRead } from '../services/access.js';
import { getOrCreateAudio, getOrCreateTranslation } from '../services/content.js';

export function contentRoutes(): Router {
  const router = Router();

  router.get('/languages', handler(async (_req, res) => {
    res.json({ languages: languages.map((l) => ({ code: l.code, label: l.label, nativeLabel: l.nativeLabel })) });
  }));

  router.post('/translate', requireAuth, rateLimit('generation'), validate(translateSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof translateSchema>>(req);
    await requireLectureRead(req.principal!, input.lectureId);
    const result = await getOrCreateTranslation(input.kind, input.lectureId, input.targetLanguage);
    res.json(result);
  }));

  router.post('/audio', requireAuth, rateLimit('audio'), validate(audioSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof audioSchema>>(req);
    const { lecture } = await requireLectureRead(req.principal!, input.lectureId);
    const profile = req.principal!;
    void profile;
    const asset = await getOrCreateAudio(
      lecture.lectureId, input.language ?? lecture.sourceLanguage, input.voice,
    );
    res.json({
      audio: { ...asset, key: undefined },
      // Stated plainly so a placeholder track is never mistaken for narration.
      simulated: asset.origin.mode === 'demo',
      provider: asset.origin.provider,
    });
  }));

  return router;
}
