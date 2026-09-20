/**
 * The lecture workspace: source access, outline, notes, annotations and
 * published clarifications.
 */
import { Router } from 'express';
import {
  annotationSchema, newId, uploadConfig, updateNotesSchema, updateOutlineSchema,
  type Annotation, type Notes, type Outline,
} from '@edfirst/core';
import {
  body, handler, notFound, param, rateLimit, requireAuth, validate,
} from '../middleware.js';
import { repositories } from '../repos/index.js';
import { providers } from '../services/providers.js';
import { requireLectureRead, requireLectureWrite } from '../services/access.js';

export function lectureRoutes(): Router {
  const router = Router();
  const repos = repositories();

  router.get('/:lectureId', requireAuth, handler(async (req, res) => {
    const { lecture, course, enrollments } = await requireLectureRead(req.principal!, param(req, 'lectureId'));
    const [outline, notes, quiz, job, progress, clarifications] = await Promise.all([
      repos.latestOutline(lecture.lectureId),
      repos.latestNotes(lecture.lectureId, lecture.sourceLanguage),
      repos.latestQuiz(lecture.lectureId),
      repos.getJob(lecture.lectureId),
      repos.getProgress(req.principal!.userId, lecture.lectureId),
      repos.listClarifications(lecture.lectureId),
    ]);

    const isInstructor = course.ownerId === req.principal!.userId
      || req.principal!.role === 'admin'
      || enrollments.some((e) => e.userId === req.principal!.userId && e.role === 'instructor');

    res.json({
      lecture,
      course,
      isInstructor,
      outline,
      notes,
      // Never the answer key: only what the client needs to offer the quiz.
      quiz: quiz ? { quizId: quiz.quizId, version: quiz.version, questionCount: quiz.questions.length, published: quiz.published } : undefined,
      job,
      progress,
      clarifications,
    });
  }));

  /** Short-lived signed URL for the source file. */
  router.get('/:lectureId/source', requireAuth, handler(async (req, res) => {
    const { lecture } = await requireLectureRead(req.principal!, param(req, 'lectureId'));
    if (!lecture.assetKey) throw notFound('This lecture has no source file.');
    const signed = await providers().storage.createDownloadUrl(lecture.assetKey, uploadConfig.signedUrlTtlSec);
    res.json({
      url: signed.url,
      expiresAt: signed.expiresAt,
      contentType: lecture.contentType,
      sourceType: lecture.sourceType,
      durationSec: lecture.durationSec,
      pageCount: lecture.pageCount,
    });
  }));

  router.get('/:lectureId/outline', requireAuth, handler(async (req, res) => {
    const { lecture } = await requireLectureRead(req.principal!, param(req, 'lectureId'));
    const outline = await repos.latestOutline(lecture.lectureId);
    if (!outline) throw notFound('This lecture has no outline yet.');
    res.json({ outline });
  }));

  /**
   * An instructor edit writes a *new version* rather than mutating the old one,
   * so annotations and citations made against the previous version keep
   * resolving.
   */
  router.put('/:lectureId/outline', requireAuth, validate(updateOutlineSchema), handler(async (req, res) => {
    const { lecture } = await requireLectureWrite(req.principal!, param(req, 'lectureId'));
    const input = body<import('zod').infer<typeof updateOutlineSchema>>(req);
    const current = await repos.latestOutline(lecture.lectureId);
    if (!current) throw notFound('This lecture has no outline yet.');

    const next: Outline = {
      ...current,
      version: current.version + 1,
      sections: input.sections.map((s) => ({
        ...(s as unknown as Outline['sections'][number]),
        editedAt: new Date().toISOString(),
      })),
      status: 'edited',
      updatedAt: new Date().toISOString(),
    };
    await repos.saveOutline(next);
    res.json({ outline: next });
  }));

  router.get('/:lectureId/notes', requireAuth, handler(async (req, res) => {
    const { lecture } = await requireLectureRead(req.principal!, param(req, 'lectureId'));
    const language = String(req.query.language ?? lecture.sourceLanguage);
    const notes = await repos.latestNotes(lecture.lectureId, language)
      ?? await repos.latestNotes(lecture.lectureId, lecture.sourceLanguage);
    if (!notes) throw notFound('This lecture has no notes yet.');

    const annotations = await repos.listAnnotations(req.principal!.userId, lecture.lectureId);
    res.json({ notes, annotations, availableLanguage: notes.language });
  }));

  router.put('/:lectureId/notes', requireAuth, rateLimit('generation'), validate(updateNotesSchema), handler(async (req, res) => {
    const { lecture } = await requireLectureWrite(req.principal!, param(req, 'lectureId'));
    const input = body<import('zod').infer<typeof updateNotesSchema>>(req);
    const current = await repos.latestNotes(lecture.lectureId, lecture.sourceLanguage);
    if (!current) throw notFound('This lecture has no notes yet.');

    const edits = new Map((input.sections ?? []).map((s) => [s.sectionId, s]));
    const next: Notes = {
      ...current,
      version: current.version + 1,
      overview: input.overview ?? current.overview,
      objectives: input.objectives ?? current.objectives,
      takeaways: input.takeaways ?? current.takeaways,
      revisionSummary: input.revisionSummary ?? current.revisionSummary,
      sections: current.sections.map((section) => {
        const edit = edits.get(section.sectionId);
        return edit ? { ...section, heading: edit.heading, body: edit.body } : section;
      }),
      status: input.publish ? 'published' : 'edited',
      editedBy: req.principal!.userId,
      updatedAt: new Date().toISOString(),
    };
    await repos.saveNotes(next);
    res.json({ notes: next });
  }));

  /* ------------------------------------------------------- annotations */

  router.get('/:lectureId/annotations', requireAuth, handler(async (req, res) => {
    const { lecture } = await requireLectureRead(req.principal!, param(req, 'lectureId'));
    res.json({ annotations: await repos.listAnnotations(req.principal!.userId, lecture.lectureId) });
  }));

  router.post('/:lectureId/annotations', requireAuth, validate(annotationSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof annotationSchema>>(req);
    const { lecture } = await requireLectureRead(req.principal!, param(req, 'lectureId'));
    const notes = await repos.latestNotes(lecture.lectureId, lecture.sourceLanguage);

    const annotation: Annotation = {
      annotationId: newId('ann'),
      userId: req.principal!.userId,
      lectureId: lecture.lectureId,
      // Pinned to the note version it was made against.
      noteVersion: notes?.version ?? 1,
      sectionId: input.sectionId,
      kind: input.kind,
      body: input.body,
      createdAt: new Date().toISOString(),
    };
    await repos.saveAnnotation(annotation);
    res.status(201).json({ annotation });
  }));

  router.delete('/:lectureId/annotations/:annotationId', requireAuth, handler(async (req, res) => {
    await requireLectureRead(req.principal!, param(req, 'lectureId'));
    await repos.deleteAnnotation(req.principal!.userId, param(req, 'lectureId'), param(req, 'annotationId'));
    res.json({ deleted: true });
  }));

  /** Instructor-approved clarifications, shown next to their source location. */
  router.get('/:lectureId/clarifications', requireAuth, handler(async (req, res) => {
    const { lecture } = await requireLectureRead(req.principal!, param(req, 'lectureId'));
    res.json({ clarifications: await repos.listClarifications(lecture.lectureId) });
  }));

  /** Extraction output, for the workspace's table and figure panels. */
  router.get('/:lectureId/extraction', requireAuth, handler(async (req, res) => {
    const { lecture } = await requireLectureRead(req.principal!, param(req, 'lectureId'));
    const extraction = await repos.getExtraction(lecture.lectureId);
    if (!extraction) throw notFound('This lecture has not been processed yet.');
    res.json({
      tables: extraction.tables,
      visuals: extraction.visuals,
      pageCount: extraction.pageCount,
      durationSec: extraction.durationSec,
      transcript: extraction.transcript,
      origin: extraction.origin,
    });
  }));

  return router;
}
