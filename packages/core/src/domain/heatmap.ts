/**
 * Video engagement aggregation.
 *
 * Raw events are per-student and are only ever read by the owning instructor.
 * The aggregate keeps counts and a distinct-student count per time bucket; it
 * carries no identifiers, so it is safe to hand to any instructor view.
 */
import { analyticsConfig } from '../config.js';
import type { EngagementEvent, HeatmapBucket, LectureHeatmap } from '../types.js';

export interface HeatmapInput {
  lectureId: string;
  courseId: string;
  durationSec: number;
  events: EngagementEvent[];
  bucketSec?: number;
  windowStart?: string;
  windowEnd?: string;
}

export function buildHeatmap(input: HeatmapInput): LectureHeatmap {
  const bucketSec = input.bucketSec ?? analyticsConfig.heatmapBucketSec;
  const duration = Math.max(bucketSec, Math.ceil(input.durationSec || bucketSec));
  const count = Math.ceil(duration / bucketSec);

  const buckets: (HeatmapBucket & { students: Set<string> })[] = Array.from({ length: count }, (_, i) => ({
    startSec: i * bucketSec,
    endSec: Math.min(duration, (i + 1) * bucketSec),
    plays: 0, pauses: 0, rewinds: 0, skips: 0,
    distinctStudents: 0, intensity: 0,
    students: new Set<string>(),
  }));

  const inWindow = (e: EngagementEvent) =>
    (!input.windowStart || e.at >= input.windowStart) &&
    (!input.windowEnd || e.at <= input.windowEnd);

  const allStudents = new Set<string>();
  let eventCount = 0;

  for (const e of input.events) {
    if (e.lectureId !== input.lectureId || !inWindow(e)) continue;
    eventCount += 1;
    allStudents.add(e.userId);

    const idx = Math.min(count - 1, Math.max(0, Math.floor(e.positionSec / bucketSec)));
    const b = buckets[idx];
    if (!b) continue;
    b.students.add(e.userId);

    switch (e.type) {
      case 'play': b.plays += 1; break;
      case 'pause': b.pauses += 1; break;
      case 'seek_backward': {
        // A rewind expresses difficulty with the segment the student jumped
        // *to*, and with everything replayed up to where they jumped from.
        b.rewinds += 1;
        const from = Math.min(count - 1, Math.max(0, Math.floor((e.fromSec ?? e.positionSec) / bucketSec)));
        for (let i = idx + 1; i <= from && i < count; i++) {
          const rb = buckets[i];
          if (rb) { rb.rewinds += 1; rb.students.add(e.userId); }
        }
        break;
      }
      case 'seek_forward': b.skips += 1; break;
      default: break;
    }
  }

  // Intensity weights deliberate revisits above incidental plays.
  const weighted = buckets.map((b) => b.rewinds * 3 + b.pauses * 2 + b.plays * 0.5);
  const peak = Math.max(1, ...weighted);

  const finalBuckets: HeatmapBucket[] = buckets.map((b, i) => ({
    startSec: b.startSec,
    endSec: b.endSec,
    plays: b.plays,
    pauses: b.pauses,
    rewinds: b.rewinds,
    skips: b.skips,
    distinctStudents: b.students.size,
    intensity: Math.round(((weighted[i] ?? 0) / peak) * 1000) / 1000,
  }));

  return {
    lectureId: input.lectureId,
    courseId: input.courseId,
    bucketSec,
    durationSec: duration,
    buckets: finalBuckets,
    eventCount,
    distinctStudents: allStudents.size,
    computedAt: new Date().toISOString(),
    windowStart: input.windowStart,
    windowEnd: input.windowEnd,
  };
}

/** The segments instructors should look at first. */
export function hotspots(heatmap: LectureHeatmap, limit = 3): HeatmapBucket[] {
  return [...heatmap.buckets]
    .filter((b) => b.rewinds > 0 || b.pauses > 0)
    .sort((a, b) => b.intensity - a.intensity)
    .slice(0, limit);
}
