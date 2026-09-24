import { strict as assert } from 'node:assert';
import { test, describe } from 'node:test';

import { applyQualifyingActivity, effectiveStreak, needsReminderToday } from '../domain/streaks.js';
import { buildPointsEvent, strongPerformanceBonus } from '../domain/points.js';
import { gradeAttempt, gradeShortAnswer, redactQuiz } from '../domain/grading.js';
import { validateQuestions } from '../domain/quizValidation.js';
import { buildSnapshot, viewFor } from '../domain/leaderboard.js';
import { applyAccessFilter, retrieve, validateCitations } from '../domain/retrieval.js';
import {
  agentEvidence, emptyTrace, evaluateStep, recordStep, stepsUsed, toolCallKey,
} from '../domain/agentLoop.js';
import { evaluateCompletion } from '../domain/completion.js';
import { buildHeatmap, hotspots } from '../domain/heatmap.js';
import { clusterQuestions } from '../domain/confusion.js';
import { aggregateQuestions, rankByFailRate } from '../domain/questionAnalytics.js';
import { buildTerms, evaluateSettlement } from '../domain/goals.js';
import { canReadCourse, canUploadToCourse } from '../domain/access.js';
import { canonicalJson, goalTermsHash } from '../util/hash.js';
import { localDate, daysBetween, nextLocalMidnight } from '../util/time.js';
import type {
  Attempt, Chunk, Course, Lecture, LectureProgress, PointsEvent, ProctoringSession,
  Question, Quiz, Streak, TutorMessage, UserProfile,
} from '../types.js';

const iso = (s: string) => new Date(s).toISOString();

/* --------------------------------------------------------------- streaks */

describe('streaks follow the profile timezone', () => {
  const tz = 'Asia/Kolkata';

  test('a late-evening UTC instant is already the next local day in +05:30', () => {
    // 2026-03-10T19:00Z is 2026-03-11 00:30 in Kolkata.
    assert.equal(localDate('2026-03-10T19:00:00Z', tz), '2026-03-11');
    assert.equal(localDate('2026-03-10T19:00:00Z', 'UTC'), '2026-03-10');
  });

  test('consecutive local days increment, same day does not', () => {
    let s: Streak | undefined;
    s = applyQualifyingActivity(s, '2026-03-10T05:00:00Z', tz);
    assert.equal(s.current, 1);
    s = applyQualifyingActivity(s, '2026-03-10T17:00:00Z', tz); // same local day
    assert.equal(s.current, 1);
    s = applyQualifyingActivity(s, '2026-03-11T05:00:00Z', tz);
    assert.equal(s.current, 2);
    assert.equal(s.longest, 2);
  });

  test('a missed day resets to 1, and longest is retained', () => {
    let s = applyQualifyingActivity(undefined, '2026-03-10T05:00:00Z', tz);
    s = applyQualifyingActivity(s, '2026-03-11T05:00:00Z', tz);
    s = applyQualifyingActivity(s, '2026-03-13T05:00:00Z', tz); // skipped the 12th
    assert.equal(s.current, 1);
    assert.equal(s.longest, 2);
  });

  test('being idle so far today does not reset the streak', () => {
    const s = applyQualifyingActivity(undefined, '2026-03-10T05:00:00Z', tz);
    // It is now the 11th locally and nothing has happened yet today.
    assert.equal(effectiveStreak(s, new Date('2026-03-11T06:00:00Z'), tz), 1);
    assert.equal(needsReminderToday(s, new Date('2026-03-11T06:00:00Z'), tz), true);
    // Only once the 12th arrives with the 11th missed does it fall to zero.
    assert.equal(effectiveStreak(s, new Date('2026-03-12T06:00:00Z'), tz), 0);
  });

  test('next local midnight lands on the following local date', () => {
    const at = new Date('2026-03-10T05:00:00Z');
    const midnight = nextLocalMidnight(at, tz);
    assert.equal(localDate(midnight, tz), '2026-03-11');
    assert.equal(daysBetween('2026-03-10', '2026-03-11'), 1);
  });
});

/* ---------------------------------------------------------------- points */

describe('points cannot be farmed', () => {
  test('the same action produces the same idempotency key', () => {
    const a = buildPointsEvent({ userId: 'u1', rule: 'lecture_completion', lectureId: 'l1', localDate: '2026-03-10', at: iso('2026-03-10T05:00:00Z') });
    const b = buildPointsEvent({ userId: 'u1', rule: 'lecture_completion', lectureId: 'l1', localDate: '2026-03-11', at: iso('2026-03-11T05:00:00Z') });
    assert.ok(a && b);
    assert.equal(a.idempotencyKey, b.idempotencyKey, 'lecture completion is scoped per lecture, not per day');
    assert.notEqual(a.eventId, b.eventId);
  });

  test('daily check-in is scoped per local day', () => {
    const a = buildPointsEvent({ userId: 'u1', rule: 'daily_checkin', localDate: '2026-03-10', at: iso('2026-03-10T05:00:00Z') });
    const b = buildPointsEvent({ userId: 'u1', rule: 'daily_checkin', localDate: '2026-03-11', at: iso('2026-03-11T05:00:00Z') });
    assert.notEqual(a!.idempotencyKey, b!.idempotencyKey);
  });

  test('different users never collide', () => {
    const a = buildPointsEvent({ userId: 'u1', rule: 'daily_checkin', localDate: '2026-03-10', at: iso('2026-03-10T05:00:00Z') });
    const b = buildPointsEvent({ userId: 'u2', rule: 'daily_checkin', localDate: '2026-03-10', at: iso('2026-03-10T05:00:00Z') });
    assert.notEqual(a!.idempotencyKey, b!.idempotencyKey);
  });

  test('the performance bonus is bounded and zero below 70%', () => {
    assert.equal(strongPerformanceBonus(69), 0);
    assert.equal(strongPerformanceBonus(100), 15);
    assert.ok(strongPerformanceBonus(85) > 0 && strongPerformanceBonus(85) < 15);
    assert.equal(buildPointsEvent({ userId: 'u1', rule: 'strong_quiz_performance', quizId: 'q1', lectureId: 'l1', localDate: '2026-03-10', at: iso('2026-03-10T05:00:00Z'), scorePct: 50 }), null);
  });
});

/* --------------------------------------------------------------- grading */

const mcq = (id: string, correct: string): Question => ({
  questionId: id, type: 'mcq', topic: 'Spread', difficulty: 'easy',
  text: `Which measure describes the spread of the data in question ${id}?`,
  options: [
    { optionId: 'a', text: 'Mean' }, { optionId: 'b', text: 'Standard deviation' },
    { optionId: 'c', text: 'Mode' }, { optionId: 'd', text: 'Count' },
  ],
  correctOptionId: correct,
  explanation: 'Standard deviation measures dispersion around the mean.',
  sourceRef: { lectureId: 'lec1', type: 'page', page: 2 },
  generationVersion: 1,
});

const shortQ: Question = {
  questionId: 'q2', type: 'short', topic: 'Outliers', difficulty: 'medium',
  text: 'Explain why the median is preferred over the mean for skewed data.',
  rubric: { mustInclude: ['outlier', 'median', 'skew'], maxScore: 3 },
  explanation: 'The median resists outliers.',
  sourceRef: { lectureId: 'lec1', type: 'page', page: 3 },
  generationVersion: 1,
};

const quiz: Quiz = {
  quizId: 'quiz1', lectureId: 'lec1', version: 1, language: 'en',
  questions: [mcq('q1', 'b'), shortQ], published: true,
  createdAt: iso('2026-01-01T00:00:00Z'), updatedAt: iso('2026-01-01T00:00:00Z'),
  origin: { mode: 'demo', provider: 'test' },
};

describe('grading happens on the server', () => {
  test('the answer key never reaches the client', () => {
    const redacted = redactQuiz(quiz);
    for (const q of redacted.questions) {
      assert.equal((q as Record<string, unknown>).correctOptionId, undefined);
      assert.equal((q as Record<string, unknown>).rubric, undefined);
      assert.equal((q as Record<string, unknown>).explanation, undefined);
    }
    assert.equal(JSON.stringify(redacted).includes('resists outliers'), false);
  });

  test('scores an MCQ and a rubric answer together', () => {
    const graded = gradeAttempt(quiz, [
      { questionId: 'q1', optionId: 'b', timeSpentMs: 5000 },
      { questionId: 'q2', text: 'The median is robust to an outlier and to skew, unlike the mean.', timeSpentMs: 30000 },
    ]);
    assert.equal(graded.responses[0]!.correct, true);
    assert.equal(graded.maxScore, 4);
    assert.ok(graded.score >= 3.9, `expected near-full marks, got ${graded.score}`);
    assert.equal(graded.scorePct >= 95, true);
  });

  test('an unanswered question scores zero, never negative', () => {
    const graded = gradeAttempt(quiz, []);
    assert.equal(graded.score, 0);
    assert.equal(graded.responses.every((r) => (r.awarded ?? 0) >= 0), true);
  });

  test('a partially correct short answer is routed to review rather than guessed', () => {
    const r = gradeShortAnswer('It has to do with the median.', { mustInclude: ['outlier', 'median', 'skew'], maxScore: 3 });
    assert.equal(r.needsReview, true);
    assert.ok(r.awarded > 0 && r.awarded < 3);
    assert.deepEqual(r.missing, ['outlier', 'skew']);
  });
});

/* ------------------------------------------------------ quiz validation */

describe('generated questions are validated before publishing', () => {
  test('rejects ambiguous, duplicate and unsupported questions', () => {
    const bad: Question[] = [
      { ...mcq('b1', 'b'), options: [{ optionId: 'a', text: 'Mean' }, { optionId: 'b', text: 'All of the above' }, { optionId: 'c', text: 'Mode' }] },
      { ...mcq('b2', 'zzz') },
      { ...mcq('b3', 'b'), options: [{ optionId: 'a', text: 'Mean' }, { optionId: 'b', text: 'Mean' }, { optionId: 'c', text: 'Mode' }] },
      { ...mcq('b4', 'b'), sourceRef: { lectureId: 'lec1', type: 'page' } },
      { ...shortQ, questionId: 'b5', rubric: undefined },
      { ...mcq('b6', 'b'), options: [{ optionId: 'a', text: 'Mean' }, { optionId: 'b', text: 'Mean!' }, { optionId: 'c', text: 'Mode' }] },
    ];
    const { accepted, rejected } = validateQuestions(bad);
    assert.equal(accepted.length, 0, 'no malformed question should be accepted');
    assert.equal(rejected.length, 6);
    assert.match(rejected[0]!.reason, /ambiguous/);
    assert.match(rejected[1]!.reason, /not among the options/);
    assert.match(rejected[2]!.reason, /duplicate options/);
    assert.match(rejected[3]!.reason, /source reference/);
    assert.match(rejected[4]!.reason, /rubric/);
    assert.match(rejected[5]!.reason, /distinct/);
  });

  test('accepts a well-formed question and drops a repeat of it', () => {
    const { accepted, rejected } = validateQuestions([mcq('g1', 'b'), { ...mcq('g2', 'b'), text: mcq('g1', 'b').text }]);
    assert.equal(accepted.length, 1);
    assert.match(rejected[0]!.reason, /duplicate question text/);
  });
});

/* ----------------------------------------------------------- leaderboard */

describe('leaderboards', () => {
  const profile = (id: string, name: string, visible = true): UserProfile => ({
    userId: id, email: `${id}@example.com`, displayName: name, role: 'student',
    preferredLanguage: 'en', timezone: 'UTC', interests: [], leaderboardVisible: visible,
    emailVerified: true, createdAt: iso('2026-01-01T00:00:00Z'), updatedAt: iso('2026-01-01T00:00:00Z'),
  });
  const ev = (userId: string, points: number, at: string): PointsEvent => ({
    eventId: `e${userId}${at}`, userId, rule: 'lecture_completion', points,
    idempotencyKey: `${userId}${at}`, courseId: 'c1', at: iso(at), localDate: at.slice(0, 10),
  });

  test('ties break on who got there first', () => {
    const snap = buildSnapshot({
      scope: 'global', period: 'all_time',
      events: [ev('u1', 50, '2026-03-02T00:00:00Z'), ev('u2', 50, '2026-03-01T00:00:00Z')],
      profiles: new Map([['u1', profile('u1', 'Ana')], ['u2', profile('u2', 'Bo')]]),
      streaks: new Map(),
    });
    assert.equal(snap.entries[0]!.userId, 'u2', 'earlier achiever ranks higher on a tie');
    assert.equal(snap.entries[0]!.rank, 1);
  });

  test('a course snapshot ignores points earned elsewhere', () => {
    const other = { ...ev('u1', 100, '2026-03-01T00:00:00Z'), courseId: 'c2' };
    const snap = buildSnapshot({
      scope: 'course', courseId: 'c1', period: 'all_time',
      events: [ev('u1', 10, '2026-03-01T00:00:00Z'), other],
      profiles: new Map([['u1', profile('u1', 'Ana')]]),
      streaks: new Map(),
    });
    assert.equal(snap.entries[0]!.points, 10);
  });

  test('an opted-out learner is hidden from others but sees their own row', () => {
    const snap = buildSnapshot({
      scope: 'global', period: 'all_time',
      events: [ev('u1', 50, '2026-03-01T00:00:00Z')],
      profiles: new Map([['u1', profile('u1', 'Ana', false)]]),
      streaks: new Map(),
    });
    assert.equal(viewFor(snap, 'u2').entries[0]!.displayName, 'Hidden learner');
    assert.equal(viewFor(snap, 'u1').entries[0]!.displayName, 'Ana');
  });
});

/* ------------------------------------------------------------- retrieval */

describe('retrieval respects access scope', () => {
  const chunk = (id: string, scope: string, content: string, embedding: number[]): Chunk => ({
    chunkId: id, courseId: 'c1', lectureId: 'lec1', accessScope: scope, sourceType: 'text',
    content, embedding, embeddingVersion: 'v1', processingVersion: 1, page: 1,
  });

  test('another learner’s private upload is never retrievable', () => {
    const chunks = [
      chunk('mine', 'user:u1', 'my private notes about entropy', [1, 0, 0]),
      chunk('theirs', 'user:u2', 'their private notes about entropy', [1, 0, 0]),
      chunk('shared', 'course:c1', 'shared course material about entropy', [1, 0, 0]),
    ];
    const visible = applyAccessFilter(chunks, { userId: 'u1', courseIds: ['c1'] });
    assert.deepEqual(visible.map((c) => c.chunkId).sort(), ['mine', 'shared']);

    const results = retrieve({ queryEmbedding: [1, 0, 0], query: 'entropy', chunks, scope: { userId: 'u1', courseIds: ['c1'] } });
    assert.equal(results.some((r) => r.chunk.chunkId === 'theirs'), false);
  });

  test('a course the user is not entitled to is excluded', () => {
    const chunks = [chunk('other', 'course:c9', 'material', [1, 0, 0])];
    assert.equal(applyAccessFilter(chunks, { userId: 'u1', courseIds: ['c1'] }).length, 0);
  });

  test('citations the model invents are discarded', () => {
    const retrieved = [{ chunk: chunk('real', 'course:c1', 'text', [1, 0, 0]), score: 1 }];
    const citations = validateCitations(['real', 'hallucinated', 'real'], retrieved);
    assert.equal(citations.length, 1);
    assert.equal(citations[0]!.chunkId, 'real');
  });
});

/* ------------------------------------------------------- agentic tutor */

describe('the tutor’s search budget terminates without the model’s help', () => {
  const chunk = (id: string, content = 'material'): Chunk => ({
    chunkId: id, courseId: 'c1', lectureId: 'lec1', accessScope: 'course:c1', sourceType: 'text',
    content, embedding: [1, 0, 0], embeddingVersion: 'v1', processingVersion: 1, page: 1,
  });
  const found = (id: string, score = 0.5, content = 'material') => ({ chunk: chunk(id, content), score });
  const budget = { maxSteps: 3, maxEvidenceChars: 10_000 };

  test('a step beyond the budget is refused', () => {
    let trace = emptyTrace();
    for (const q of ['one', 'two', 'three']) {
      trace = recordStep(trace, { tool: 'search_chunks', args: { query: q }, chunks: [found(q)], durationMs: 1 });
    }
    assert.equal(stepsUsed(trace), 3);
    assert.deepEqual(
      evaluateStep(trace, 'search_chunks', { query: 'four' }, budget),
      { run: false, reason: 'budget-exhausted' },
    );
  });

  test('the same search twice is refused, and costs no budget', () => {
    let trace = recordStep(emptyTrace(), {
      tool: 'search_chunks', args: { query: 'box plot' }, chunks: [found('a')], durationMs: 1,
    });
    // Same query, different spacing and case: still the same search.
    const decision = evaluateStep(trace, 'search_chunks', { query: 'Box  Plot' }, budget);
    assert.deepEqual(decision, { run: false, reason: 'duplicate' });

    trace = recordStep(trace, {
      tool: 'search_chunks', args: { query: 'Box  Plot' }, chunks: [], durationMs: 0, skipped: 'duplicate',
    });
    // A refusal is recorded for the trace but does not spend a step.
    assert.equal(stepsUsed(trace), 1);
    assert.equal(trace.steps.length, 2);
    assert.deepEqual(evaluateStep(trace, 'search_chunks', { query: 'whiskers' }, budget), { run: true });
  });

  test('the same id from two searches is one piece of evidence, at its best score', () => {
    let trace = recordStep(emptyTrace(), {
      tool: 'search_chunks', args: { query: 'spread' }, chunks: [found('shared', 0.4)], durationMs: 1,
    });
    trace = recordStep(trace, {
      tool: 'search_chunks', args: { query: 'range' }, chunks: [found('shared', 0.9), found('other', 0.2)], durationMs: 1,
    });
    assert.deepEqual(trace.gathered.map((g) => g.chunk.chunkId), ['shared', 'other']);
    assert.equal(trace.gathered[0]!.score, 0.9);
  });

  test('a citation is validated against everything the tools returned, and nothing else', () => {
    let trace = recordStep(emptyTrace(), {
      tool: 'search_chunks', args: { query: 'median' }, chunks: [found('step1')], durationMs: 1,
    });
    trace = recordStep(trace, {
      tool: 'fetch_page', args: { lectureId: 'lec1', page: 2 }, chunks: [found('step2')], durationMs: 1,
    });

    const cited = validateCitations(['step2', 'step1', 'never-returned'], agentEvidence(trace));
    assert.deepEqual(cited.map((c) => c.chunkId).sort(), ['step1', 'step2']);
  });

  test('gathered evidence is still trimmed to the character budget', () => {
    let trace = emptyTrace();
    trace = recordStep(trace, {
      tool: 'search_chunks',
      args: { query: 'long' },
      chunks: [found('big', 0.9, 'x'.repeat(400)), found('spill', 0.1, 'y'.repeat(400))],
      durationMs: 1,
    });
    assert.deepEqual(agentEvidence(trace, 500).map((e) => e.chunk.chunkId), ['big']);
  });

  test('a refused step is visible in the trace, so a stalled search is explainable', () => {
    const trace = recordStep(emptyTrace(), {
      tool: 'search_chunks', args: { query: 'again' }, chunks: [], durationMs: 0, skipped: 'budget-exhausted',
    });
    assert.equal(trace.steps[0]!.skipped, 'budget-exhausted');
    assert.equal(trace.steps[0]!.returned, 0);
    assert.deepEqual(trace.steps[0]!.chunkIds, []);
  });

  test('a call key does not collide across tools', () => {
    assert.notEqual(
      toolCallKey('fetch_page', { lectureId: 'lec1', page: 1 }),
      toolCallKey('search_chunks', { lectureId: 'lec1', page: 1 }),
    );
  });
});

/* ------------------------------------------------------------ completion */

describe('lecture completion needs evidence', () => {
  const lecture: Lecture = {
    lectureId: 'lec1', courseId: 'c1', title: 'Spread', description: '', sourceLanguage: 'en',
    sourceType: 'video', durationSec: 100, status: 'ready', order: 1, createdBy: 'i1',
    createdAt: iso('2026-01-01T00:00:00Z'), updatedAt: iso('2026-01-01T00:00:00Z'),
  };
  const progress = (watched: number): LectureProgress => ({
    userId: 'u1', lectureId: 'lec1', courseId: 'c1', watchedSec: watched, pagesViewed: [],
    quizPassed: false, updatedAt: iso('2026-01-01T00:00:00Z'),
  });
  const attempt = (pct: number): Attempt => ({
    attemptId: 'a1', quizId: 'quiz1', lectureId: 'lec1', courseId: 'c1', userId: 'u1',
    mode: 'qualifying', quizVersion: 1, scoringRulesVersion: 1,
    startedAt: iso('2026-01-01T00:00:00Z'), submittedAt: iso('2026-01-01T00:10:00Z'),
    responses: [], score: pct, maxScore: 100,
  });

  test('opening the page alone never completes a lecture', () => {
    const r = evaluateCompletion({ lecture, progress: progress(0), qualifyingAttempts: [] });
    assert.equal(r.complete, false);
    assert.equal(r.evidence, undefined);
    assert.equal(r.missing.length, 2);
  });

  test('watching without passing the quiz is not complete', () => {
    assert.equal(evaluateCompletion({ lecture, progress: progress(95), qualifyingAttempts: [] }).complete, false);
  });

  test('coverage plus a qualifying score records evidence', () => {
    const r = evaluateCompletion({ lecture, progress: progress(95), qualifyingAttempts: [attempt(75)] });
    assert.equal(r.complete, true);
    assert.equal(r.evidence?.quizScorePct, 75);
    assert.ok(r.evidence?.rule.includes('video_coverage'));
  });
});

/* -------------------------------------------------------------- heatmap */

describe('engagement heatmap reflects recorded events', () => {
  const base = { lectureId: 'lec1', courseId: 'c1', at: iso('2026-03-01T00:00:00Z') };
  const evs = [
    { ...base, eventId: '1', userId: 'u1', type: 'play' as const, positionSec: 0 },
    { ...base, eventId: '2', userId: 'u1', type: 'pause' as const, positionSec: 46 },
    { ...base, eventId: '3', userId: 'u1', type: 'seek_backward' as const, positionSec: 44, fromSec: 58 },
    { ...base, eventId: '4', userId: 'u2', type: 'seek_backward' as const, positionSec: 46, fromSec: 55 },
    { ...base, eventId: '5', userId: 'u3', type: 'seek_forward' as const, positionSec: 10 },
  ];

  test('rewinds concentrate on the replayed segment', () => {
    const hm = buildHeatmap({ lectureId: 'lec1', courseId: 'c1', durationSec: 120, events: evs, bucketSec: 15 });
    assert.equal(hm.eventCount, 5);
    assert.equal(hm.distinctStudents, 3);
    const top = hotspots(hm, 1)[0]!;
    assert.ok(top.startSec <= 46 && top.endSec > 44, 'hotspot covers the replayed segment');
    assert.ok(top.rewinds >= 2);
    assert.equal(hm.buckets.every((b) => b.intensity >= 0 && b.intensity <= 1), true);
  });

  test('an empty lecture produces an honest empty aggregate, not placeholders', () => {
    const hm = buildHeatmap({ lectureId: 'lec1', courseId: 'c1', durationSec: 60, events: [] });
    assert.equal(hm.eventCount, 0);
    assert.equal(hm.distinctStudents, 0);
    assert.equal(hm.buckets.every((b) => b.intensity === 0), true);
  });
});

/* -------------------------------------------------- question analytics */

describe('question analytics rank by real fail rate', () => {
  test('surfaces the hardest question and the most-picked wrong option', () => {
    const attempts: Attempt[] = [
      { attemptId: 'a1', quizId: 'quiz1', lectureId: 'lec1', courseId: 'c1', userId: 'u1', mode: 'practice', quizVersion: 1, scoringRulesVersion: 1, startedAt: iso('2026-03-01T00:00:00Z'), submittedAt: iso('2026-03-01T00:05:00Z'), responses: [{ questionId: 'q1', optionId: 'a', timeSpentMs: 4000, correct: false }, { questionId: 'q2', text: 'x', timeSpentMs: 2000, correct: true }] },
      { attemptId: 'a2', quizId: 'quiz1', lectureId: 'lec1', courseId: 'c1', userId: 'u2', mode: 'practice', quizVersion: 1, scoringRulesVersion: 1, startedAt: iso('2026-03-01T00:00:00Z'), submittedAt: iso('2026-03-01T00:05:00Z'), responses: [{ questionId: 'q1', optionId: 'a', timeSpentMs: 6000, correct: false }, { questionId: 'q2', text: 'y', timeSpentMs: 2000, correct: true }] },
    ];
    const rows = rankByFailRate(quiz, aggregateQuestions(quiz, attempts));
    assert.equal(rows[0]!.questionId, 'q1');
    assert.equal(rows[0]!.failRatePct, 100);
    assert.equal(rows[0]!.avgTimeMs, 5000);
    assert.equal(rows[0]!.topIncorrectOption?.text, 'Mean');
    assert.equal(rows[1]!.failRatePct, 0);
  });
});

/* ------------------------------------------------------------ confusion */

describe('confusion insights count distinct learners', () => {
  const msg = (id: string, userId: string, content: string, embedding: number[], at = '2026-03-01T00:00:00Z'): TutorMessage & { userId: string; lectureId: string } => ({
    messageId: id, conversationId: 'conv', role: 'user', content, language: 'en',
    createdAt: iso(at), embedding, userId, lectureId: 'lec1',
  });

  test('one talkative student never produces an insight', () => {
    const clusters = clusterQuestions({
      lectureId: 'lec1', courseId: 'c1', now: new Date('2026-03-02T00:00:00Z'),
      messages: [
        msg('m1', 'u1', 'what is standard deviation', [1, 0, 0]),
        msg('m2', 'u1', 'explain standard deviation again', [0.99, 0.05, 0]),
        msg('m3', 'u1', 'standard deviation meaning?', [0.98, 0.06, 0]),
        msg('m4', 'u1', 'std dev please', [0.97, 0.07, 0]),
      ],
    });
    assert.equal(clusters.length, 0, 'volume from one student is not a signal about the material');
  });

  test('three distinct students asking the same thing does', () => {
    const clusters = clusterQuestions({
      lectureId: 'lec1', courseId: 'c1', now: new Date('2026-03-02T00:00:00Z'),
      messages: [
        msg('m1', 'u1', 'what is standard deviation', [1, 0, 0]),
        msg('m2', 'u2', 'explain standard deviation', [0.99, 0.05, 0]),
        msg('m3', 'u3', 'standard deviation meaning? email me at a@b.com', [0.98, 0.06, 0]),
        msg('m4', 'u4', 'how do I compute a median', [0, 1, 0]),
      ],
      summarise: () => ({ summary: 'Standard deviation', proposedClarification: 'Clarify dispersion.' }),
    });
    assert.equal(clusters.length, 1);
    assert.equal(clusters[0]!.distinctStudents, 3);
    assert.equal(clusters[0]!.messageCount, 3);
    assert.equal(clusters[0]!.samples.length, 3);
    assert.equal(clusters[0]!.samples.some((s) => s.includes('a@b.com')), false, 'samples are anonymised');
  });

  test('questions outside the time window are ignored', () => {
    const clusters = clusterQuestions({
      lectureId: 'lec1', courseId: 'c1', now: new Date('2026-06-01T00:00:00Z'), windowDays: 14,
      messages: [
        msg('m1', 'u1', 'what is standard deviation', [1, 0, 0], '2026-03-01T00:00:00Z'),
        msg('m2', 'u2', 'explain standard deviation', [0.99, 0.05, 0], '2026-03-01T00:00:00Z'),
        msg('m3', 'u3', 'std dev?', [0.98, 0.06, 0], '2026-03-01T00:00:00Z'),
      ],
    });
    assert.equal(clusters.length, 0);
  });
});

/* ---------------------------------------------------------------- goals */

describe('goal settlement', () => {
  const terms = buildTerms({
    type: 'min_quiz_score', courseId: 'c1', lectureIds: ['lec1'], quizIds: ['quiz1'],
    quizVersions: { quiz1: 1 }, deadline: iso('2026-04-01T00:00:00Z'),
    minScorePct: 70, proctoringRequired: true,
  });

  const goal = {
    goalId: 'g1', userId: 'u1', courseId: 'c1', walletAddress: '0x' + '1'.repeat(40),
    terms, termsHash: goalTermsHash(terms),
    stake: { token: 'native', amount: '1000', symbol: 'EDU', decimals: 18 },
    chainStatus: 'active' as const, chainId: 656476,
    createdAt: iso('2026-03-01T00:00:00Z'), updatedAt: iso('2026-03-01T00:00:00Z'),
  };

  const attempt = (over: Partial<Attempt> = {}): Attempt => ({
    attemptId: 'a1', quizId: 'quiz1', lectureId: 'lec1', courseId: 'c1', userId: 'u1',
    mode: 'qualifying', quizVersion: 1, scoringRulesVersion: 1,
    startedAt: iso('2026-03-10T00:00:00Z'), submittedAt: iso('2026-03-10T00:30:00Z'),
    responses: [], score: 80, maxScore: 100, goalId: 'g1', ...over,
  });

  test('the terms hash is stable regardless of key order', () => {
    const a = canonicalJson({ b: 1, a: [3, { z: 1, y: 2 }] });
    const b = canonicalJson({ a: [3, { y: 2, z: 1 }], b: 1 });
    assert.equal(a, b);
    assert.match(goal.termsHash, /^0x[0-9a-f]{64}$/);
  });

  test('changing any term changes the hash', () => {
    assert.notEqual(goalTermsHash({ ...terms, minScorePct: 71 }), goal.termsHash);
  });

  test('a qualifying score above the bar is achieved', () => {
    const r = evaluateSettlement({
      goal, lectures: new Map(), progress: new Map(), attempts: [attempt()],
      proctoringSessions: new Map(), now: new Date('2026-04-02T00:00:00Z'),
    });
    assert.equal(r.outcome, 'achieved');
    assert.equal(r.payoutBps, 10000);
  });

  test('practice attempts never count toward a staked goal', () => {
    const r = evaluateSettlement({
      goal, lectures: new Map(), progress: new Map(),
      attempts: [attempt({ mode: 'practice', score: 100 })],
      proctoringSessions: new Map(), now: new Date('2026-04-02T00:00:00Z'),
    });
    assert.equal(r.outcome, 'missed');
  });

  test('an attempt on a different quiz version is not counted', () => {
    const r = evaluateSettlement({
      goal, lectures: new Map(), progress: new Map(),
      attempts: [attempt({ quizVersion: 2, score: 100 })],
      proctoringSessions: new Map(), now: new Date('2026-04-02T00:00:00Z'),
    });
    assert.equal(r.outcome, 'missed');
  });

  test('an attempt submitted after the deadline is not counted', () => {
    const r = evaluateSettlement({
      goal, lectures: new Map(), progress: new Map(),
      attempts: [attempt({ submittedAt: iso('2026-04-05T00:00:00Z'), score: 100 })],
      proctoringSessions: new Map(), now: new Date('2026-04-06T00:00:00Z'),
    });
    assert.equal(r.outcome, 'missed');
  });

  test('a flagged but unreviewed attempt blocks settlement in both directions', () => {
    const session: ProctoringSession = {
      sessionId: 'p1', attemptId: 'a1', userId: 'u1', courseId: 'c1', lectureId: 'lec1',
      status: 'completed', recordingKeys: [], frameKeys: [],
      signals: [{ type: 'no_face', atMs: 1000, source: 'client' }], flagged: true,
      startedAt: iso('2026-03-10T00:00:00Z'), deleteAfter: iso('2026-04-10T00:00:00Z'), simulated: true,
    };
    const r = evaluateSettlement({
      goal, lectures: new Map(), progress: new Map(),
      attempts: [attempt({ flagged: true, proctoringSessionId: 'p1' })],
      proctoringSessions: new Map([['p1', session]]),
      now: new Date('2026-04-02T00:00:00Z'),
    });
    assert.equal(r.blockedBy, 'pending_proctoring_review');
    assert.equal(r.outcome, 'void');
    assert.equal(r.payoutBps, 0, 'the stake is neither released nor forfeited while review is pending');
  });

  test('once reviewed as a concern, the attempt stops counting', () => {
    const session: ProctoringSession = {
      sessionId: 'p1', attemptId: 'a1', userId: 'u1', courseId: 'c1', lectureId: 'lec1',
      status: 'completed', recordingKeys: [], frameKeys: [], signals: [], flagged: true,
      reviewedBy: 'i1', reviewOutcome: 'concern', reviewedAt: iso('2026-04-01T00:00:00Z'),
      startedAt: iso('2026-03-10T00:00:00Z'), deleteAfter: iso('2026-04-10T00:00:00Z'), simulated: true,
    };
    const r = evaluateSettlement({
      goal, lectures: new Map(), progress: new Map(),
      attempts: [attempt({ flagged: true, proctoringSessionId: 'p1' })],
      proctoringSessions: new Map([['p1', session]]),
      now: new Date('2026-04-02T00:00:00Z'),
    });
    assert.equal(r.outcome, 'missed');
  });

  test('settlement is refused before the deadline when the goal is unmet', () => {
    const r = evaluateSettlement({
      goal, lectures: new Map(), progress: new Map(), attempts: [attempt({ score: 10 })],
      proctoringSessions: new Map(), now: new Date('2026-03-15T00:00:00Z'),
    });
    assert.equal(r.outcome, 'void');
    assert.match(r.reasons[0]!, /deadline has not passed/);
  });
});

/* ----------------------------------------------------------- access */

describe('course access', () => {
  const course = (over: Partial<Course> = {}): Course => ({
    courseId: 'c1', title: 'T', description: '', ownerId: 'i1', visibility: 'private',
    language: 'en', proctoringPolicy: 'optional', personal: false, tags: [],
    createdAt: iso('2026-01-01T00:00:00Z'), updatedAt: iso('2026-01-01T00:00:00Z'), ...over,
  });
  const student = { userId: 'u1', role: 'student' as const, email: 'u1@example.com' };

  test('a private course is invisible to a non-owner', () => {
    assert.equal(canReadCourse(student, course(), []), false);
    assert.equal(canReadCourse({ ...student, role: 'admin' }, course(), []), true);
  });

  test('an enrolled-visibility course needs an enrollment', () => {
    const c = course({ visibility: 'enrolled' });
    assert.equal(canReadCourse(student, c, []), false);
    assert.equal(canReadCourse(student, c, [{ courseId: 'c1', userId: 'u1', role: 'student', joinedAt: iso('2026-01-01T00:00:00Z') }]), true);
  });

  test('a student may upload only into their own personal course', () => {
    assert.equal(canUploadToCourse(student, course({ visibility: 'public' }), []), false);
    assert.equal(canUploadToCourse(student, course({ personal: true, ownerId: 'u1' }), []), true);
  });
});
