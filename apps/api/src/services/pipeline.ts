/**
 * The lecture processing pipeline.
 *
 * Stages run in order and each persists its own intermediate result, so any one
 * of them can be retried on its own. Re-running quiz generation does not
 * re-transcribe a video, and a failure in one stage leaves the earlier stages'
 * output intact — the lecture becomes *partially ready* rather than failed,
 * and the interface says which part is missing.
 *
 * Idempotency: the job key derives from the asset checksum, so a duplicate
 * upload event resolves to the existing job instead of creating a second
 * lecture or paying for a second transcription.
 */
import type {
  Chunk, ExtractionResult, LectureStatus, Notes, Outline, ProcessingJob,
  Quiz, StageName, StageState, VisualAnalysis,
} from '@edfirst/core';
import {
  appConfig, assembleExtraction, buildChunks, idempotencyKey, newId,
  validateQuestions,
} from '@edfirst/core';
import { DemoCapabilityError } from '@edfirst/providers-demo';
import { logger } from '../logger.js';
import { repositories } from '../repos/index.js';
import { providers } from './providers.js';
import { notify } from './notifications.js';

const STAGES: StageName[] = [
  'uploaded', 'queued', 'extracting', 'analyzing_visuals',
  'generating_outline', 'generating_notes', 'generating_quiz', 'indexing',
];

/** Stages a caller may retry individually. */
export const RETRYABLE_STAGES: StageName[] = STAGES.slice(2);

export function newJob(lectureId: string, courseId: string, checksum: string | undefined): ProcessingJob {
  const now = new Date().toISOString();
  return {
    jobId: newId('job'),
    lectureId,
    courseId,
    idempotencyKey: idempotencyKey('lecture-processing', lectureId, checksum ?? lectureId),
    stages: STAGES.map((stage) => ({
      stage,
      status: stage === 'uploaded' ? 'succeeded' : 'pending',
      attempts: stage === 'uploaded' ? 1 : 0,
      ...(stage === 'uploaded' ? { finishedAt: now } : {}),
    })),
    overallStatus: 'queued',
    processingVersion: appConfig.processingVersion,
    createdAt: now,
    updatedAt: now,
  };
}

/** Key a PDF page's figure is addressed by when the extractor gives no image.
 *  Exported so the demo seeder can store an analysis against the same key. */
export const pdfFigureKey = (assetKey: string, page: number): string => `${assetKey}#page=${page}`;

const setStage = (job: ProcessingJob, stage: StageName, patch: Partial<StageState>): void => {
  const entry = job.stages.find((s) => s.stage === stage);
  if (entry) Object.assign(entry, patch);
  job.updatedAt = new Date().toISOString();
};

const stageOf = (job: ProcessingJob, stage: StageName): StageState | undefined =>
  job.stages.find((s) => s.stage === stage);

/** Overall status derived from the stages, never set independently. */
function deriveStatus(job: ProcessingJob): LectureStatus {
  const running = job.stages.find((s) => s.status === 'running');
  if (running) return running.stage as LectureStatus;

  const failed = job.stages.filter((s) => s.status === 'failed');
  const succeeded = job.stages.filter((s) => s.status === 'succeeded');

  if (!failed.length && succeeded.length === job.stages.length) return 'ready';
  if (failed.length) {
    // Notes or quiz present means there is something usable to study.
    const usable = succeeded.some((s) => s.stage === 'generating_notes' || s.stage === 'generating_outline');
    return usable ? 'partially_ready' : 'failed';
  }
  return 'queued';
}

async function persist(job: ProcessingJob, detail?: string): Promise<void> {
  const repos = repositories();
  job.overallStatus = deriveStatus(job);
  await repos.saveJob(job);
  const lecture = await repos.getLecture(job.lectureId);
  if (lecture) {
    await repos.saveLecture({
      ...lecture,
      status: job.overallStatus,
      statusDetail: detail ?? (job.overallStatus === 'partially_ready' || job.overallStatus === 'failed'
        ? job.stages.find((s) => s.status === 'failed')?.error
        : undefined),
      updatedAt: new Date().toISOString(),
    });
  }
}

interface StageContext {
  job: ProcessingJob;
  lectureId: string;
  courseId: string;
}

/**
 * Runs one stage, recording attempts and honouring the retryable flag. A
 * capability gap in demo mode (no speech recognition, no ffmpeg) is recorded as
 * non-retryable with a message that says what to do about it.
 */
async function runStage(
  ctx: StageContext, stage: StageName, fn: () => Promise<{ artifactKey?: string } | void>,
): Promise<boolean> {
  const { job } = ctx;
  const existing = stageOf(job, stage);
  if (existing?.status === 'succeeded') return true;

  const log = logger.child({ jobId: job.jobId, lectureId: ctx.lectureId, stage });
  setStage(job, stage, { status: 'running', startedAt: new Date().toISOString(), attempts: (existing?.attempts ?? 0) + 1 });
  await persist(job);

  try {
    const result = await fn();
    setStage(job, stage, {
      status: 'succeeded', finishedAt: new Date().toISOString(), error: undefined, retryable: undefined,
      ...(result?.artifactKey ? { artifactKey: result.artifactKey } : {}),
    });
    await persist(job);
    log.info('stage succeeded');
    return true;
  } catch (error) {
    const retryable = !(error instanceof DemoCapabilityError);
    const message = error instanceof Error ? error.message : 'Unknown error';
    setStage(job, stage, {
      status: 'failed', finishedAt: new Date().toISOString(), error: message, retryable,
    });
    await persist(job);
    log.error('stage failed', { retryable, reason: message });
    return false;
  }
}

/* --------------------------------------------------------------- stages */

async function extract(ctx: StageContext): Promise<void> {
  const repos = repositories();
  const p = providers();
  const lecture = await repos.getLecture(ctx.lectureId);
  if (!lecture?.assetKey && lecture?.sourceType !== 'text') throw new Error('This lecture has no uploaded source file.');

  if (lecture!.sourceType === 'text') {
    const stored = await p.storage.get(lecture!.assetKey!);
    const text = stored ? Buffer.from(stored).toString('utf8') : '';
    await repos.saveExtraction(assembleExtraction({
      lectureId: ctx.lectureId, processingVersion: appConfig.processingVersion,
      pages: [{ page: 1, text }], pageCount: 1,
      origin: { mode: p.mode, provider: 'inline-text' },
    }));
    return;
  }

  if (lecture!.sourceType === 'pdf') {
    const result = await p.documents.extract({ key: lecture!.assetKey! });
    await repos.saveExtraction(assembleExtraction({
      lectureId: ctx.lectureId, processingVersion: appConfig.processingVersion,
      pages: result.pages, tables: result.tables, pageCount: result.pageCount,
      origin: result.origin,
    }));
    await repos.saveLecture({ ...lecture!, pageCount: result.pageCount, updatedAt: new Date().toISOString() });
    // Figure regions are carried to the visual stage through the job artifact.
    await p.storage.put(
      `processing/${ctx.lectureId}/visual-regions.json`,
      JSON.stringify(result.visualRegions), 'application/json',
    );
    return;
  }

  const result = await p.transcription.transcribe({
    key: lecture!.assetKey!, languageCode: lecture!.sourceLanguage, durationHintSec: lecture!.durationSec,
  });
  await repos.saveExtraction(assembleExtraction({
    lectureId: ctx.lectureId, processingVersion: appConfig.processingVersion,
    transcript: result.segments, durationSec: result.durationSec,
    origin: result.origin,
  }));
  await repos.saveLecture({ ...lecture!, durationSec: result.durationSec, updatedAt: new Date().toISOString() });
}

async function analyzeVisuals(ctx: StageContext): Promise<void> {
  const repos = repositories();
  const p = providers();
  const extraction = await repos.getExtraction(ctx.lectureId);
  const lecture = await repos.getLecture(ctx.lectureId);
  if (!extraction || !lecture) throw new Error('Extraction output is missing; run the extracting stage first.');

  const visuals: VisualAnalysis[] = [];

  if (lecture.sourceType === 'pdf') {
    const raw = await p.storage.get(`processing/${ctx.lectureId}/visual-regions.json`);
    const regions = raw
      ? (JSON.parse(Buffer.from(raw).toString('utf8')) as { page: number; imageKey?: string }[])
      : [];
    for (const region of regions) {
      const context = extraction.text.find((t) => t.page === region.page)?.text;
      visuals.push(await p.vision.describeVisual({
        imageKey: region.imageKey ?? pdfFigureKey(lecture.assetKey!, region.page),
        contextText: context, page: region.page,
      }));
    }
  } else if (lecture.sourceType === 'video') {
    const frames = await p.frames.extractFrames({
      key: lecture.assetKey!, durationSec: lecture.durationSec ?? 0,
    });
    for (const frame of frames.frames) {
      const nearby = extraction.transcript
        ?.filter((s) => Math.abs(s.startSec - frame.timeSec) < 30)
        .map((s) => s.text).join(' ');
      visuals.push(await p.vision.describeVisual({
        imageKey: frame.imageKey, contextText: nearby, timeSec: frame.timeSec,
      }));
    }
  }

  await repos.saveExtraction({ ...extraction, visuals });
}

async function generateOutline(ctx: StageContext): Promise<void> {
  const repos = repositories();
  const p = providers();
  const [extraction, lecture, previous] = await Promise.all([
    repos.getExtraction(ctx.lectureId),
    repos.getLecture(ctx.lectureId),
    repos.latestOutline(ctx.lectureId),
  ]);
  if (!extraction || !lecture) throw new Error('Extraction output is missing; run the extracting stage first.');

  const generated = await p.generation.generateOutline({
    lectureId: ctx.lectureId, title: lecture.title, sourceType: lecture.sourceType,
    extraction, language: lecture.sourceLanguage,
  });
  if (!generated.sections.length) throw new Error('No outline could be derived from this material.');

  // A new version, never an overwrite: an instructor's edits to an earlier
  // version and any citation pointing at it both keep resolving.
  await repos.saveOutline({
    ...generated,
    outlineId: previous?.outlineId ?? newId('otl'),
    version: (previous?.version ?? 0) + 1,
    status: 'generated',
    updatedAt: new Date().toISOString(),
  });
}

async function generateNotes(ctx: StageContext): Promise<void> {
  const repos = repositories();
  const p = providers();
  const [extraction, lecture, outline] = await Promise.all([
    repos.getExtraction(ctx.lectureId),
    repos.getLecture(ctx.lectureId),
    repos.latestOutline(ctx.lectureId),
  ]);
  if (!extraction || !lecture || !outline) throw new Error('The outline is missing; run the outline stage first.');

  const previous = await repos.latestNotes(ctx.lectureId, lecture.sourceLanguage);
  const generated = await p.generation.generateNotes({
    lectureId: ctx.lectureId, title: lecture.title, outline, extraction, language: lecture.sourceLanguage,
  });
  if (!generated.sections.length) throw new Error('No notes could be generated from this material.');

  await repos.saveNotes({
    ...generated,
    noteId: previous?.noteId ?? newId('nts'),
    version: (previous?.version ?? 0) + 1,
    status: 'generated',
    createdAt: previous?.createdAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
}

async function generateQuiz(ctx: StageContext): Promise<void> {
  const repos = repositories();
  const p = providers();
  const [extraction, lecture, outline] = await Promise.all([
    repos.getExtraction(ctx.lectureId),
    repos.getLecture(ctx.lectureId),
    repos.latestOutline(ctx.lectureId),
  ]);
  if (!extraction || !lecture || !outline) throw new Error('The outline is missing; run the outline stage first.');
  const notes = await repos.latestNotes(ctx.lectureId, lecture.sourceLanguage);
  if (!notes) throw new Error('Notes are missing; run the notes stage first.');

  const previous = await repos.latestQuiz(ctx.lectureId);
  const generated = await p.generation.generateQuiz({
    lectureId: ctx.lectureId, title: lecture.title, outline, notes, extraction,
    language: lecture.sourceLanguage, count: 8,
  });

  // Nothing malformed, ambiguous or duplicated is published.
  const { accepted, rejected } = validateQuestions(generated.questions);
  if (!accepted.length) {
    throw new Error(`Every generated question failed validation (${rejected.length} rejected). The material may be too short.`);
  }

  const quiz: Quiz = {
    quizId: previous?.quizId ?? newId('qz'),
    lectureId: ctx.lectureId,
    version: (previous?.version ?? 0) + 1,
    language: lecture.sourceLanguage,
    questions: accepted,
    published: true,
    rejected,
    createdAt: previous?.createdAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    origin: generated.origin,
  };
  await repos.saveQuiz(quiz);
}

async function index(ctx: StageContext): Promise<void> {
  const repos = repositories();
  const p = providers();
  const [extraction, lecture, course] = await Promise.all([
    repos.getExtraction(ctx.lectureId),
    repos.getLecture(ctx.lectureId),
    repos.getCourse(ctx.courseId),
  ]);
  if (!extraction || !lecture || !course) throw new Error('Extraction output is missing; run the extracting stage first.');

  // A personal upload is scoped to its owner; course material to the course.
  const accessScope = course.personal ? `user:${lecture.createdBy}` : `course:${course.courseId}`;

  const drafts = buildChunks(extraction, {
    courseId: ctx.courseId, lectureId: ctx.lectureId, accessScope,
    embeddingVersion: 'pending', processingVersion: appConfig.processingVersion,
  });
  if (!drafts.length) throw new Error('There was no indexable content in this lecture.');

  const embedded = await p.embeddings.embed(drafts.map((d) => d.content));
  const chunks: Chunk[] = drafts.map((d, i) => ({
    ...d, embedding: embedded.vectors[i] ?? [], embeddingVersion: embedded.version,
  }));

  await repos.deleteChunks(ctx.lectureId);
  await repos.saveChunks(chunks);
  await p.vectors.upsert(chunks);
}

/* ------------------------------------------------------------ the runner */

const RUNNERS: Partial<Record<StageName, (ctx: StageContext) => Promise<void>>> = {
  extracting: extract,
  analyzing_visuals: analyzeVisuals,
  generating_outline: generateOutline,
  generating_notes: generateNotes,
  generating_quiz: generateQuiz,
  indexing: index,
};

/**
 * Runs the pipeline from the first stage that has not succeeded.
 *
 * Visual analysis is allowed to fail without stopping the run: a lecture whose
 * figures could not be interpreted still produces notes and a quiz, and the
 * interface reports the gap.
 */
export async function runPipeline(lectureId: string, opts: { onlyStage?: StageName } = {}): Promise<ProcessingJob> {
  const repos = repositories();
  const job = await repos.getJob(lectureId);
  if (!job) throw new Error(`No processing job exists for lecture ${lectureId}.`);

  const lecture = await repos.getLecture(lectureId);
  if (!lecture) throw new Error(`Lecture ${lectureId} no longer exists.`);
  const ctx: StageContext = { job, lectureId, courseId: lecture.courseId };

  setStage(job, 'queued', { status: 'succeeded', finishedAt: new Date().toISOString(), attempts: 1 });

  if (opts.onlyStage) {
    const runner = RUNNERS[opts.onlyStage];
    if (!runner) throw new Error(`Stage ${opts.onlyStage} cannot be retried on its own.`);
    // Later stages depend on this one's output, so they are reset with it.
    const from = STAGES.indexOf(opts.onlyStage);
    for (const stage of STAGES.slice(from)) setStage(job, stage, { status: 'pending', error: undefined });
  }

  for (const stage of STAGES.slice(2)) {
    const runner = RUNNERS[stage];
    if (!runner) continue;
    if (stageOf(job, stage)?.status === 'succeeded') continue;

    const ok = await runStage(ctx, stage, () => runner(ctx));
    if (ok) continue;

    if (stage === 'analyzing_visuals') {
      // Figures are a bonus, not a prerequisite. Carry on without them.
      logger.warn('continuing without visual analysis', { jobId: job.jobId, lectureId });
      continue;
    }
    break;
  }

  await persist(job);

  if (job.overallStatus === 'ready' || job.overallStatus === 'partially_ready') {
    await notify(lecture.createdBy, {
      kind: 'processing',
      title: job.overallStatus === 'ready' ? `“${lecture.title}” is ready` : `“${lecture.title}” is partly ready`,
      body: job.overallStatus === 'ready'
        ? 'Notes, an outline and a quiz have been generated.'
        : job.stages.find((s) => s.status === 'failed')?.error ?? 'Some stages did not complete.',
      href: `/lectures/${lectureId}`,
    });
  } else if (job.overallStatus === 'failed') {
    await notify(lecture.createdBy, {
      kind: 'processing',
      title: `“${lecture.title}” could not be processed`,
      body: job.stages.find((s) => s.status === 'failed')?.error ?? 'Processing failed.',
      href: `/lectures/${lectureId}`,
    });
  }

  return job;
}

/** Fire-and-forget for the local server; Step Functions drives this on AWS. */
export function runPipelineInBackground(lectureId: string): void {
  void runPipeline(lectureId).catch((error) => {
    logger.error('pipeline crashed', { lectureId, reason: (error as Error).message });
  });
}

export type { ExtractionResult, Notes, Outline };
