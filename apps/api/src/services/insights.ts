/**
 * Common-confusion detection.
 *
 * Runs over the questions students asked the tutor about one lecture, groups
 * the semantically similar ones and surfaces a cluster only once enough
 * *distinct* students have asked. Samples are anonymised before they reach an
 * instructor.
 */
import type { ConfusionCluster, Principal, SourceRef } from '@edfirst/core';
import { clusterQuestions, confusionConfig, newId, retrieve } from '@edfirst/core';
import { forbidden, notFound } from '../middleware.js';
import { logger } from '../logger.js';
import { repositories } from '../repos/index.js';
import { providers } from './providers.js';

export async function recomputeConfusion(lectureId: string): Promise<ConfusionCluster[]> {
  const repos = repositories();
  const p = providers();

  const lecture = await repos.getLecture(lectureId);
  if (!lecture) return [];

  const messages = await repos.listLectureQuestions(lectureId);
  if (!messages.length) return [];

  const chunks = await repos.listChunks(lectureId);

  // An operator override wins; otherwise the embedding provider's own
  // recommendation, because the threshold only means something relative to the
  // space the vectors live in.
  const similarityThreshold = confusionConfig.similarityThresholdOverride
    ?? p.embeddings.recommendedSimilarityThreshold
    ?? confusionConfig.defaultSimilarityThreshold;

  const clusters = clusterQuestions({
    lectureId,
    courseId: lecture.courseId,
    messages,
    similarityThreshold,
    minDistinctStudents: confusionConfig.minDistinctStudents,
    // Locates the cluster in the source material so the instructor can jump
    // straight to the page or timestamp students are struggling with.
    locate: (texts): SourceRef | undefined => {
      const sample = messages.find((m) => m.content === texts[0]);
      const embedding = sample?.embedding;
      if (!embedding) return undefined;
      const hit = retrieve({
        queryEmbedding: embedding,
        query: texts.join(' '),
        chunks,
        scope: { userId: 'system', courseIds: [lecture.courseId], lectureId },
        topK: 1,
      })[0];
      if (!hit) return undefined;
      return hit.chunk.page !== undefined
        ? { lectureId, type: 'page', page: hit.chunk.page }
        : { lectureId, type: 'timestamp', timeSec: Math.round(hit.chunk.timeStartSec ?? 0) };
    },
    summarise: () => ({ summary: '', proposedClarification: '' }),
  });

  // The summary and the proposed clarification come from the provider, grounded
  // in the lecture's own material.
  const enriched: ConfusionCluster[] = [];
  for (const cluster of clusters) {
    const evidence = chunks
      .filter((c) => cluster.locationRef?.page === undefined || c.page === cluster.locationRef.page)
      .slice(0, 3)
      .map((c) => c.content);
    const described = await p.generation.summariseConfusion({
      questions: cluster.samples, lectureTitle: lecture.title, evidence,
    });
    enriched.push({ ...cluster, summary: described.summary, proposedClarification: described.proposedClarification });
  }

  await repos.replaceClusters(lectureId, enriched);
  logger.info('confusion insights recomputed', {
    lectureId, clusters: enriched.length,
    minDistinctStudents: confusionConfig.minDistinctStudents, similarityThreshold,
  });
  return enriched;
}

export async function approveClarification(
  principal: Principal, lectureId: string, clusterId: string, bodyText: string, publish: boolean,
): Promise<{ cluster: ConfusionCluster; clarificationId?: string }> {
  const repos = repositories();
  const clusters = await repos.listClusters(lectureId);
  const cluster = clusters.find((c) => c.clusterId === clusterId);
  if (!cluster) throw notFound('That insight no longer exists.');

  const lecture = await repos.getLecture(lectureId);
  if (!lecture) throw notFound('That lecture no longer exists.');
  const course = await repos.getCourse(lecture.courseId);
  if (!course) throw notFound('That course no longer exists.');
  if (course.ownerId !== principal.userId && principal.role !== 'admin') {
    throw forbidden('Only this course’s instructors can publish a clarification.');
  }

  const next: ConfusionCluster = {
    ...cluster,
    status: publish ? 'approved' : 'dismissed',
    approvedBy: principal.userId,
    proposedClarification: bodyText,
  };
  await repos.saveCluster(next);

  if (!publish) return { cluster: next };

  // A clarification only becomes authoritative once an instructor says so.
  const clarificationId = newId('clr');
  await repos.saveClarification({
    clarificationId,
    clusterId,
    lectureId,
    courseId: lecture.courseId,
    body: bodyText,
    locationRef: cluster.locationRef,
    publishedBy: principal.userId,
    publishedAt: new Date().toISOString(),
  });
  return { cluster: next, clarificationId };
}
