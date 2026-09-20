/**
 * Common-confusion detection.
 *
 * Groups semantically similar tutor questions asked within a course the
 * instructor owns. An insight surfaces only once enough *distinct students*
 * asked — message volume from one determined student is not a signal about the
 * material.
 */
import { confusionConfig } from '../config.js';
import type { ConfusionCluster, SourceRef, TutorMessage } from '../types.js';
import { newId } from '../util/ids.js';
import { cosineSimilarity } from '../util/vector.js';

export interface ClusterInput {
  lectureId: string;
  courseId: string;
  messages: (TutorMessage & { userId: string; lectureId: string })[];
  now?: Date;
  similarityThreshold?: number;
  windowDays?: number;
  minDistinctStudents?: number;
  /** Resolves a cluster's location in the source material. */
  locate?: (texts: string[]) => SourceRef | undefined;
  /** Produces the summary and the proposed clarification. */
  summarise?: (texts: string[]) => { summary: string; proposedClarification: string };
}

interface WorkingCluster {
  centroid: number[];
  members: { text: string; userId: string; at: string }[];
  students: Set<string>;
}

const anonymise = (text: string): string =>
  text
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.]+\b/g, '[email]')
    .replace(/\b\d{4,}\b/g, '[number]')
    .trim();

export function clusterQuestions(input: ClusterInput): ConfusionCluster[] {
  const threshold = input.similarityThreshold ?? confusionConfig.similarityThreshold;
  const windowDays = input.windowDays ?? confusionConfig.windowDays;
  const minStudents = input.minDistinctStudents ?? confusionConfig.minDistinctStudents;
  const now = input.now ?? new Date();
  const windowStart = new Date(now.getTime() - windowDays * 86_400_000).toISOString();

  const candidates = input.messages
    .filter((m) => m.role === 'user' && m.lectureId === input.lectureId)
    .filter((m) => m.createdAt >= windowStart)
    .filter((m) => Array.isArray(m.embedding) && m.embedding.length > 0)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));

  const clusters: WorkingCluster[] = [];

  for (const m of candidates) {
    const emb = m.embedding as number[];
    let best: { cluster: WorkingCluster; score: number } | undefined;
    for (const c of clusters) {
      const score = cosineSimilarity(c.centroid, emb);
      if (score >= threshold && (!best || score > best.score)) best = { cluster: c, score };
    }
    if (best) {
      const c = best.cluster;
      const n = c.members.length;
      c.centroid = c.centroid.map((v, i) => (v * n + (emb[i] ?? 0)) / (n + 1));
      c.members.push({ text: m.content, userId: m.userId, at: m.createdAt });
      c.students.add(m.userId);
    } else {
      clusters.push({
        centroid: [...emb],
        members: [{ text: m.content, userId: m.userId, at: m.createdAt }],
        students: new Set([m.userId]),
      });
    }
  }

  return clusters
    .filter((c) => c.students.size >= minStudents)
    .sort((a, b) => b.students.size - a.students.size)
    .map((c) => {
      const texts = c.members.map((m) => m.text);
      const described = input.summarise?.(texts) ?? {
        summary: texts[0] ? texts[0].slice(0, 120) : 'Recurring question',
        proposedClarification: '',
      };
      // Representative samples: distinct students only, so one student's
      // rephrasings cannot fill the list.
      const samples: string[] = [];
      const seenStudents = new Set<string>();
      for (const m of c.members) {
        if (seenStudents.has(m.userId)) continue;
        seenStudents.add(m.userId);
        samples.push(anonymise(m.text));
        if (samples.length >= confusionConfig.maxSamples) break;
      }
      return {
        clusterId: newId('cfz'),
        lectureId: input.lectureId,
        courseId: input.courseId,
        summary: described.summary,
        distinctStudents: c.students.size,
        messageCount: c.members.length,
        samples,
        locationRef: input.locate?.(texts),
        proposedClarification: described.proposedClarification,
        status: 'new' as const,
        windowStart,
        windowEnd: now.toISOString(),
        computedAt: now.toISOString(),
      };
    });
}
