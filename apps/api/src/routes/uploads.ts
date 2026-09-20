/**
 * Uploads and the processing pipeline's control surface.
 *
 * The upload itself goes straight to storage through a signed URL: the file
 * never passes through this service. Type and size are validated before the URL
 * is issued and the recorded size is checked again on completion.
 */
import { Router } from 'express';
import {
  completeUploadSchema, createTextLectureSchema, createUploadSchema, localDate,
  newId, retryStageSchema, sha256Hex, uploadConfig, type Lecture,
} from '@edfirst/core';
import {
  badRequest, body, conflict, forbidden, handler, notFound, param, rateLimit,
  requireAuth, validate,
} from '../middleware.js';
import { logger } from '../logger.js';
import { repositories } from '../repos/index.js';
import { providers } from '../services/providers.js';
import { requireCourseUpload, requireLectureRead, requireLectureWrite } from '../services/access.js';
import { newJob, RETRYABLE_STAGES, runPipeline, runPipelineInBackground } from '../services/pipeline.js';
import { config } from '../config.js';

export function uploadRoutes(): Router {
  const router = Router();
  const repos = repositories();

  const enforceQuota = async (userId: string, timezone: string) => {
    const used = await repos.bumpUploadQuota(userId, localDate(new Date(), timezone));
    if (used > uploadConfig.dailyUploadQuota) {
      throw forbidden(`You have reached the daily upload limit of ${uploadConfig.dailyUploadQuota} files.`);
    }
  };

  /** Step 1: validate, create the lecture record, return a signed upload URL. */
  router.post('/', requireAuth, rateLimit('upload'), validate(createUploadSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof createUploadSchema>>(req);
    const { course } = await requireCourseUpload(req.principal!, input.courseId);

    const allowed: readonly string[] = input.sourceType === 'pdf' ? uploadConfig.allowedPdfTypes : uploadConfig.allowedVideoTypes;
    if (!allowed.includes(input.contentType)) {
      throw badRequest(`${input.contentType} is not supported here. Allowed: ${allowed.join(', ')}.`);
    }
    const maxBytes = input.sourceType === 'pdf' ? uploadConfig.maxPdfBytes : uploadConfig.maxVideoBytes;
    if (input.bytes > maxBytes) {
      throw badRequest(`That file is ${(input.bytes / 1e6).toFixed(1)} MB. The limit here is ${(maxBytes / 1e6).toFixed(0)} MB.`);
    }

    const profile = await repos.getUser(req.principal!.userId);
    await enforceQuota(req.principal!.userId, profile?.timezone ?? 'UTC');

    const existing = await repos.listLectures(course.courseId);
    const lectureId = newId('lec');
    const extension = input.fileName.includes('.') ? input.fileName.split('.').pop() : 'bin';
    const key = `courses/${course.courseId}/lectures/${lectureId}/source.${extension}`;

    const lecture: Lecture = {
      lectureId,
      courseId: course.courseId,
      title: input.title,
      description: input.description,
      sourceLanguage: input.sourceLanguage,
      sourceType: input.sourceType,
      assetKey: key,
      contentType: input.contentType,
      bytes: input.bytes,
      status: 'uploaded',
      order: existing.length + 1,
      createdBy: req.principal!.userId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await repos.saveLecture(lecture);

    const signed = await providers().storage.createUploadUrl({
      key, contentType: input.contentType, maxBytes, ttlSec: uploadConfig.signedUrlTtlSec,
    });

    res.status(201).json({ lecture, upload: signed });
  }));

  /**
   * Step 2: the client reports the upload finished.
   *
   * The job key derives from the asset checksum, so re-reporting the same
   * upload resolves to the job that already exists rather than creating a
   * second lecture or paying for a second transcription.
   */
  router.post('/complete', requireAuth, validate(completeUploadSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof completeUploadSchema>>(req);
    const { lecture } = await requireLectureWrite(req.principal!, input.lectureId);

    const head = await providers().storage.head(lecture.assetKey!);
    if (!head) throw badRequest('That upload has not arrived in storage yet.');

    const maxBytes = lecture.sourceType === 'pdf' ? uploadConfig.maxPdfBytes : uploadConfig.maxVideoBytes;
    if (head.bytes > maxBytes) {
      await providers().storage.delete(lecture.assetKey!);
      throw badRequest('The uploaded file is larger than the limit and has been discarded.');
    }

    const checksum = input.checksum ?? sha256Hex(`${lecture.assetKey}:${head.bytes}`);
    await repos.saveAsset({
      assetId: newId('ast'), lectureId: lecture.lectureId, key: lecture.assetKey!,
      contentType: head.contentType, bytes: head.bytes, checksum, kind: 'source',
      createdAt: new Date().toISOString(),
    });

    const existing = await repos.getJob(lecture.lectureId);
    const job = existing ?? newJob(lecture.lectureId, lecture.courseId, checksum);
    if (existing && existing.idempotencyKey === job.idempotencyKey && existing.overallStatus !== 'failed') {
      logger.info('duplicate upload completion ignored', { lectureId: lecture.lectureId, jobId: existing.jobId });
      return res.json({ job: existing, duplicate: true });
    }

    await repos.saveJob(job);
    await repos.saveLecture({ ...lecture, bytes: head.bytes, status: 'queued', updatedAt: new Date().toISOString() });

    if (config.inlineProcessing) runPipelineInBackground(lecture.lectureId);
    res.status(202).json({ job, duplicate: false });
  }));

  /** A written lesson: no upload, straight into the pipeline. */
  router.post('/text', requireAuth, rateLimit('upload'), validate(createTextLectureSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof createTextLectureSchema>>(req);
    const { course } = await requireCourseUpload(req.principal!, input.courseId);

    const profile = await repos.getUser(req.principal!.userId);
    await enforceQuota(req.principal!.userId, profile?.timezone ?? 'UTC');

    const lectureId = newId('lec');
    const key = `courses/${course.courseId}/lectures/${lectureId}/source.md`;
    await providers().storage.put(key, input.body, 'text/markdown');

    const existing = await repos.listLectures(course.courseId);
    const lecture: Lecture = {
      lectureId, courseId: course.courseId, title: input.title, description: input.description,
      sourceLanguage: input.sourceLanguage, sourceType: 'text', assetKey: key,
      contentType: 'text/markdown', bytes: Buffer.byteLength(input.body),
      status: 'queued', order: existing.length + 1, createdBy: req.principal!.userId,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    await repos.saveLecture(lecture);

    const job = newJob(lectureId, course.courseId, sha256Hex(input.body));
    await repos.saveJob(job);
    if (config.inlineProcessing) runPipelineInBackground(lectureId);

    res.status(202).json({ lecture, job });
  }));

  router.get('/:lectureId/status', requireAuth, handler(async (req, res) => {
    const { lecture } = await requireLectureRead(req.principal!, param(req, 'lectureId'));
    const job = await repos.getJob(lecture.lectureId);
    if (!job) throw notFound('This lecture has no processing job.');
    res.json({
      job,
      lecture,
      retryableStages: RETRYABLE_STAGES,
      // Which stages have usable output, so the UI can offer what exists.
      available: {
        outline: !!(await repos.latestOutline(lecture.lectureId)),
        notes: !!(await repos.latestNotes(lecture.lectureId, lecture.sourceLanguage)),
        quiz: !!(await repos.latestQuiz(lecture.lectureId)),
      },
    });
  }));

  /**
   * Retries a single stage. Retrying quiz generation does not re-transcribe:
   * each stage's persisted output is reused by the stages that follow it.
   */
  router.post('/:lectureId/retry', requireAuth, rateLimit('generation'), validate(retryStageSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof retryStageSchema>>(req);
    const { lecture } = await requireLectureWrite(req.principal!, param(req, 'lectureId'));

    const job = await repos.getJob(lecture.lectureId);
    if (!job) throw notFound('This lecture has no processing job.');
    if (job.stages.some((s) => s.status === 'running')) throw conflict('This lecture is already being processed.');

    const result = await runPipeline(lecture.lectureId, { onlyStage: input.stage });
    res.json({ job: result });
  }));

  router.delete('/:lectureId', requireAuth, handler(async (req, res) => {
    const { lecture } = await requireLectureWrite(req.principal!, param(req, 'lectureId'));
    const storage = providers().storage;

    // Deleting content removes its source artifacts and its retrieval records,
    // so nothing indexed outlives the material it came from.
    const removedChunks = await repos.deleteChunks(lecture.lectureId);
    await providers().vectors.deleteByLecture(lecture.lectureId);
    const removedObjects = await storage.deletePrefix(`courses/${lecture.courseId}/lectures/${lecture.lectureId}/`);
    if (lecture.assetKey) await storage.delete(lecture.assetKey);
    await repos.deleteLecture(lecture);

    logger.info('lecture deleted', {
      lectureId: lecture.lectureId, userId: req.principal!.userId, removedChunks, removedObjects,
    });
    res.json({ deleted: true, removedChunks, removedObjects });
  }));

  return router;
}
