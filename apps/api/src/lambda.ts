/**
 * AWS Lambda entry points.
 *
 * `apiHandler` sits behind API Gateway. The remaining handlers are the targets
 * of the Step Functions state machine and the EventBridge schedules defined in
 * `infra/template.yaml`, so the same code runs locally and deployed.
 */
import serverlessExpress from 'serverless-http';
import { createApp } from './app.js';
import { logger } from './logger.js';
import { repositories } from './repos/index.js';
import { runPipeline } from './services/pipeline.js';
import { deleteExpiredRecordings } from './services/proctoring.js';
import { rebuildLeaderboards } from './services/leaderboards.js';
import { recomputeCourse } from './services/analytics.js';
import { recomputeConfusion } from './services/insights.js';
import { sendStreakReminders } from './jobs.js';

export const apiHandler = serverlessExpress(createApp());

/** One Step Functions task: run (or retry) a single pipeline stage. */
export const processLectureHandler = async (event: {
  lectureId: string; stage?: string;
}): Promise<{ lectureId: string; status: string; stages: unknown[] }> => {
  const job = await runPipeline(event.lectureId, {
    onlyStage: event.stage as Parameters<typeof runPipeline>[1] extends { onlyStage?: infer S } ? S : never,
  });
  return { lectureId: event.lectureId, status: job.overallStatus, stages: job.stages };
};

/** S3 ObjectCreated → EventBridge → this. Idempotent on the asset checksum. */
export const uploadEventHandler = async (event: {
  detail?: { object?: { key?: string } };
}): Promise<{ started: boolean; lectureId?: string }> => {
  const key = event.detail?.object?.key;
  if (!key) return { started: false };

  // Keys are `courses/<courseId>/lectures/<lectureId>/source.<ext>`.
  const match = key.match(/^courses\/([^/]+)\/lectures\/([^/]+)\//);
  if (!match) return { started: false };
  const lectureId = match[2]!;

  const job = await repositories().getJob(lectureId);
  if (!job) {
    logger.warn('upload event for a lecture with no job', { lectureId });
    return { started: false };
  }
  await runPipeline(lectureId);
  return { started: true, lectureId };
};

export const retentionHandler = async (): Promise<{ sessions: number; objects: number }> => {
  const result = await deleteExpiredRecordings();
  logger.info('retention job finished', result);
  return result;
};

export const analyticsHandler = async (): Promise<{ courses: number }> => {
  const repos = repositories();
  const courses = await repos.listPublicCourses(500);
  for (const course of courses) {
    await recomputeCourse(course.courseId);
    for (const lecture of await repos.listLectures(course.courseId)) {
      await recomputeConfusion(lecture.lectureId);
    }
  }
  await rebuildLeaderboards(courses.map((c) => c.courseId));
  return { courses: courses.length };
};

export const remindersHandler = async (): Promise<{ sent: number }> => sendStreakReminders();
