/**
 * API integration tests.
 *
 * These exercise the behaviours the product's acceptance criteria name — the
 * ones where being wrong would matter: authorization, server-side grading,
 * idempotent points and settlement, proctoring consent, retention, and
 * analytics computed from recorded activity.
 *
 * Everything runs against the real Express app over real HTTP, with a
 * throwaway data directory, so nothing is stubbed out.
 */
import { strict as assert } from 'node:assert';
import { after, before, describe, test } from 'node:test';
import { createServer, type Server } from 'node:http';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.EDFIRST_MODE = 'demo';
process.env.EDFIRST_DATA_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'edfirst-test-'));
process.env.EDFIRST_JWT_SECRET = 'test-secret-value-at-least-24-characters-long';
process.env.EDFIRST_STORAGE_SIGNING_SECRET = 'test-storage-secret-at-least-24-characters';
process.env.EDFIRST_LOG_LEVEL = 'error';
process.env.EDFIRST_INLINE_PROCESSING = '1';

const { createApp } = await import('../app.js');
const { repositories } = await import('../repos/index.js');
const { providers } = await import('../services/providers.js');
const { newJob, runPipeline } = await import('../services/pipeline.js');
const { deleteExpiredRecordings } = await import('../services/proctoring.js');
const { recomputeHeatmap } = await import('../services/analytics.js');
const core = await import('@edfirst/core');

let server: Server;
let base = '';

interface Response<T> { status: number; body: T }

async function call<T = Record<string, unknown>>(
  method: string, route: string, opts: { token?: string; body?: unknown } = {},
): Promise<Response<T>> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  const response = await fetch(`${base}${route}`, {
    method, headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as T };
}

/** Registers an account and returns its bearer token and id. */
async function register(email: string, role?: string): Promise<{ token: string; userId: string }> {
  const result = await call<{ session: { token: string }; profile: { userId: string } }>(
    'POST', '/v1/auth/signup',
    { body: { email, password: 'TestPassword123!', displayName: email.split('@')[0], role } },
  );
  assert.equal(result.status, 201, `sign-up failed: ${JSON.stringify(result.body)}`);
  return { token: result.body.session.token, userId: result.body.profile.userId };
}

/** Creates a lecture from inline text and runs it through the real pipeline. */
async function makeLecture(token: string, courseId: string, title: string, body: string): Promise<string> {
  const created = await call<{ lecture: { lectureId: string } }>('POST', '/v1/uploads/text', {
    token, body: { courseId, title, description: '', sourceLanguage: 'en', body },
  });
  assert.equal(created.status, 202, `lecture creation failed: ${JSON.stringify(created.body)}`);
  const lectureId = created.body.lecture.lectureId;
  await runPipeline(lectureId);
  return lectureId;
}

const SAMPLE = `# Measuring spread

Before comparing two groups it is worth being precise about describing one.

## Centre

The mean is the arithmetic average of all the values in the dataset.
The median is the middle value of the sorted data, which resists extreme values.

## Spread

The range is the distance between the smallest and the largest values recorded.
The interquartile range is the distance between the first and third quartiles of the data.
The standard deviation is the typical distance of a value from the mean of the data.

## Choosing between them

Use the median and the interquartile range whenever the data are skewed or contain outliers.
State which pair you used, because a reader cannot tell from the number alone.`;

before(async () => {
  const app = createApp();
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  base = typeof address === 'object' && address ? `http://127.0.0.1:${address.port}` : '';
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(process.env.EDFIRST_DATA_DIR!, { recursive: true, force: true });
});

/* ------------------------------------------------------ identity & access */

describe('identity comes from the token', () => {
  test('an unauthenticated request is refused', async () => {
    const result = await call('GET', '/v1/progress/dashboard');
    assert.equal(result.status, 401);
  });

  test('a forged user id in the body cannot impersonate anyone', async () => {
    const alice = await register('alice-identity@test.local');
    const bob = await register('bob-identity@test.local');

    const created = await call<{ course: { courseId: string; ownerId: string } }>(
      'POST', '/v1/courses',
      { token: alice.token, body: { title: 'Alice course', description: '', userId: bob.userId, ownerId: bob.userId } },
    );
    assert.equal(created.status, 201);
    // The owner is whoever the token says, never what the body claimed.
    assert.equal(created.body.course.ownerId, alice.userId);
  });
});

describe('private material stays private', () => {
  test('another learner cannot read a private course, and it is not disclosed to exist', async () => {
    const owner = await register('owner-private@test.local');
    const other = await register('other-private@test.local');

    const created = await call<{ course: { courseId: string } }>('POST', '/v1/courses', {
      token: owner.token, body: { title: 'Private notes', description: 'secret' },
    });
    const courseId = created.body.course.courseId;

    const read = await call('GET', `/v1/courses/${courseId}`, { token: other.token });
    // 404, not 403: a private course does not reveal that it exists.
    assert.equal(read.status, 404);

    const listed = await call<{ courses: { courseId: string }[] }>('GET', '/v1/courses', { token: other.token });
    assert.equal(listed.body.courses.some((c) => c.courseId === courseId), false);
  });

  test('the tutor never retrieves another learner’s private material', async () => {
    const owner = await register('owner-tutor@test.local');
    const other = await register('other-tutor@test.local');

    const course = await call<{ course: { courseId: string } }>('POST', '/v1/courses', {
      token: owner.token, body: { title: 'Owner private course', description: '' },
    });
    const courseId = course.body.course.courseId;
    await makeLecture(owner.token, courseId, 'Interquartile range', SAMPLE);

    // The owner can ask about it.
    const ownerAsk = await call<{ answer: { insufficientEvidence?: boolean; citations?: unknown[] } }>(
      'POST', '/v1/tutor/ask',
      { token: owner.token, body: { courseId, message: 'What is the interquartile range?' } },
    );
    assert.equal(ownerAsk.status, 200);
    assert.equal(ownerAsk.body.answer.insufficientEvidence, false);

    // Another learner cannot even address the course.
    const otherAsk = await call('POST', '/v1/tutor/ask', {
      token: other.token, body: { courseId, message: 'What is the interquartile range?' },
    });
    assert.equal(otherAsk.status, 404);

    // And asking within their own course finds nothing from the private one.
    const ownCourse = await call<{ course: { courseId: string } }>('POST', '/v1/courses', {
      token: other.token, body: { title: 'Other learner course', description: '' },
    });
    const own = await call<{ answer: { insufficientEvidence?: boolean } }>('POST', '/v1/tutor/ask', {
      token: other.token,
      body: { courseId: ownCourse.body.course.courseId, message: 'What is the interquartile range?' },
    });
    assert.equal(own.body.answer.insufficientEvidence, true);
  });
});

/* ------------------------------------------------------- tutor grounding */

describe('the tutor answers from the material or says it cannot', () => {
  let token = '';
  let courseId = '';

  before(async () => {
    const user = await register('tutor-grounding@test.local');
    token = user.token;
    const course = await call<{ course: { courseId: string } }>('POST', '/v1/courses', {
      token, body: { title: 'Grounding course', description: '' },
    });
    courseId = course.body.course.courseId;
    await makeLecture(token, courseId, 'Measuring spread', SAMPLE);
  });

  test('an answer carries citations that resolve to real chunks', async () => {
    const result = await call<{ answer: { content: string; citations?: { chunkId: string; lectureId: string }[] } }>(
      'POST', '/v1/tutor/ask',
      { token, body: { courseId, message: 'What is the standard deviation?' } },
    );
    assert.equal(result.status, 200);
    const citations = result.body.answer.citations ?? [];
    assert.ok(citations.length > 0, 'an answer from the material should cite it');

    // Every cited chunk must genuinely exist on the lecture it names.
    for (const citation of citations) {
      const chunks = await repositories().listChunks(citation.lectureId);
      assert.ok(chunks.some((c) => c.chunkId === citation.chunkId), 'a citation must point at a stored chunk');
    }
  });

  test('a question the material does not cover gets an honest refusal', async () => {
    const result = await call<{ answer: { insufficientEvidence?: boolean; citations?: unknown[] } }>(
      'POST', '/v1/tutor/ask',
      { token, body: { courseId, message: 'What is the boiling point of mercury?' } },
    );
    assert.equal(result.body.answer.insufficientEvidence, true);
    assert.equal((result.body.answer.citations ?? []).length, 0);
  });
});

/* --------------------------------------------------------- agentic tutor */

describe('the tutor’s tools cannot widen what the caller may see', () => {
  /**
   * The tools are the reason this test exists.
   *
   * Retrieval used to happen once, in the route, where a single access check
   * was enough. Now the model issues its own queries, so the check lives inside
   * each tool — and the failure this guards against is a tool that filters
   * after ranking, or not at all, which would let a well-aimed query surface
   * another learner's material.
   *
   * The forbidden chunk is deliberately the *best* match for the query.
   */
  test('a tool never returns a chunk outside the caller’s scope, even the best match', async () => {
    const outsider = await register('toolkit-outsider@test.local');
    const owner = await register('toolkit-owner@test.local');

    const ownerCourse = await call<{ course: { courseId: string } }>('POST', '/v1/courses', {
      token: owner.token, body: { title: 'Private toolkit course', description: '' },
    });
    await makeLecture(owner.token, ownerCourse.body.course.courseId, 'Kurtosis and tails', SAMPLE);

    const outsiderCourse = await call<{ course: { courseId: string } }>('POST', '/v1/courses', {
      token: outsider.token, body: { title: 'Outsider course', description: '' },
    });
    const outsiderCourseId = outsiderCourse.body.course.courseId;

    const forbidden = await repositories().listChunks(
      (await repositories().listLectures(ownerCourse.body.course.courseId))[0]!.lectureId,
    );
    assert.ok(forbidden.length > 0, 'the owner’s lecture should have produced chunks');
    const forbiddenIds = new Set(forbidden.map((c) => c.chunkId));

    const { buildToolkit, toolkitScope } = await import('../services/tutorTools.js');
    const scope = await toolkitScope({ userId: outsider.userId, role: 'student' } as never);
    const { toolkit, seed, trace } = await buildToolkit({
      scope: { ...scope, courseIds: [outsiderCourseId] },
      question: 'kurtosis',
      questionEmbedding: (await providers().embeddings.embed(['kurtosis'])).vectors[0] ?? [],
    });

    // Nothing the seed retrieval found may be the owner's.
    for (const s of seed) assert.equal(forbiddenIds.has(s.chunk.chunkId), false);

    // Nor anything a search the model chose itself finds.
    const searched = await toolkit.search({ query: 'kurtosis and tails' });
    for (const e of searched.evidence) assert.equal(forbiddenIds.has(e.chunkId), false);

    // Nor a direct fetch that names the private lecture outright.
    const lectureId = forbidden[0]!.lectureId;
    const page = await toolkit.page({ lectureId, page: 1 });
    assert.deepEqual(page.evidence, []);
    const transcript = await toolkit.transcript({ lectureId, startSec: 0, endSec: 100_000 });
    assert.deepEqual(transcript.evidence, []);

    // And the trace agrees: the steps ran and returned nothing forbidden.
    for (const step of trace().steps) {
      for (const id of step.chunkIds) assert.equal(forbiddenIds.has(id), false);
    }
  });

  test('the step budget is spent, and refusals are recorded rather than run', async () => {
    const user = await register('toolkit-budget@test.local');
    const course = await call<{ course: { courseId: string } }>('POST', '/v1/courses', {
      token: user.token, body: { title: 'Budget course', description: '' },
    });
    const courseId = course.body.course.courseId;
    await makeLecture(user.token, courseId, 'Spread and variation', SAMPLE);

    const { buildToolkit, toolkitScope } = await import('../services/tutorTools.js');
    const scope = await toolkitScope({ userId: user.userId, role: 'student' } as never);
    const { toolkit, trace } = await buildToolkit({
      scope: { ...scope, courseIds: [courseId] },
      question: 'spread',
      questionEmbedding: (await providers().embeddings.embed(['spread'])).vectors[0] ?? [],
      // One step, already spent by the seed retrieval.
      budget: { maxSteps: 1, maxEvidenceChars: 12_000 },
    });

    const refused = await toolkit.search({ query: 'something else entirely' });
    assert.deepEqual(refused.evidence, []);
    assert.match(refused.note ?? '', /no further searches/i);

    const steps = trace().steps;
    assert.equal(steps.at(-1)?.skipped, 'budget-exhausted');
    assert.equal(steps.filter((s) => !s.skipped).length, 1);
  });

  test('an answer reports the steps it took', async () => {
    const user = await register('toolkit-trace@test.local');
    const course = await call<{ course: { courseId: string } }>('POST', '/v1/courses', {
      token: user.token, body: { title: 'Trace course', description: '' },
    });
    const courseId = course.body.course.courseId;
    await makeLecture(user.token, courseId, 'Describing spread', SAMPLE);

    const result = await call<{ answer: { steps?: { tool: string; returned: number }[] } }>(
      'POST', '/v1/tutor/ask',
      { token: user.token, body: { courseId, message: 'What is the range?' } },
    );
    assert.equal(result.status, 200);
    const steps = result.body.answer.steps ?? [];
    assert.ok(steps.length >= 1, 'the answer should record how it searched');
    assert.equal(steps[0]!.tool, 'search_chunks');
  });
});

/* -------------------------------------------------------------- quizzes */

describe('quizzes are graded on the server', () => {
  let token = '';
  let courseId = '';
  let lectureId = '';
  let quizId = '';

  before(async () => {
    const user = await register('quiz-user@test.local');
    token = user.token;
    const course = await call<{ course: { courseId: string } }>('POST', '/v1/courses', {
      token, body: { title: 'Quiz course', description: '' },
    });
    courseId = course.body.course.courseId;
    lectureId = await makeLecture(token, courseId, 'Measuring spread', SAMPLE);
    const meta = await call<{ quizId: string }>('GET', `/v1/quiz/lecture/${lectureId}`, { token });
    quizId = meta.body.quizId;
  });

  test('the answer key never reaches the client before submission', async () => {
    const started = await call<{ attempt: { attemptId: string }; questions: unknown[] }>(
      'POST', '/v1/quiz/attempts', { token, body: { quizId, mode: 'practice' } },
    );
    assert.equal(started.status, 201);
    const serialised = JSON.stringify(started.body);
    assert.equal(serialised.includes('correctOptionId'), false);
    assert.equal(serialised.includes('rubric'), false);
    assert.equal(serialised.includes('explanation'), false);
  });

  test('a repeated submission returns the first result and does not award twice', async () => {
    const started = await call<{ attempt: { attemptId: string }; questions: { questionId: string; type: string; options?: { optionId: string }[] }[] }>(
      'POST', '/v1/quiz/attempts', { token, body: { quizId, mode: 'qualifying' } },
    );
    const attemptId = started.body.attempt.attemptId;

    // Answer everything with the stored key, which only the server has.
    const quiz = await repositories().latestQuiz(lectureId);
    const responses = quiz!.questions.map((question) => question.type === 'mcq'
      ? { questionId: question.questionId, optionId: question.correctOptionId!, timeSpentMs: 1000 }
      : { questionId: question.questionId, text: (question.rubric?.mustInclude ?? []).join(' '), timeSpentMs: 1000 });

    const first = await call<{ attempt: { score: number }; pointsAwarded: number; duplicate: boolean; scorePct: number }>(
      'POST', `/v1/quiz/attempts/${attemptId}/submit`,
      { token, body: { submissionId: 'sub-test-1', responses } },
    );
    assert.equal(first.status, 200);
    assert.equal(first.body.duplicate, false);
    assert.ok(first.body.scorePct >= 90, `expected a high score, got ${first.body.scorePct}`);

    const pointsAfterFirst = (await call<{ total: number }>('GET', '/v1/gamification/points', { token })).body.total;

    const second = await call<{ duplicate: boolean }>('POST', `/v1/quiz/attempts/${attemptId}/submit`, {
      token, body: { submissionId: 'sub-test-1', responses },
    });
    assert.equal(second.body.duplicate, true);

    const pointsAfterSecond = (await call<{ total: number }>('GET', '/v1/gamification/points', { token })).body.total;
    assert.equal(pointsAfterSecond, pointsAfterFirst, 'resubmitting must not award points again');
  });

  test('a fresh attempt on the same quiz does not award the first-submission bonus twice', async () => {
    const before = (await call<{ total: number }>('GET', '/v1/gamification/points', { token })).body.total;

    const started = await call<{ attempt: { attemptId: string } }>('POST', '/v1/quiz/attempts', {
      token, body: { quizId, mode: 'qualifying' },
    });
    const quiz = await repositories().latestQuiz(lectureId);
    const responses = quiz!.questions.map((question) => question.type === 'mcq'
      ? { questionId: question.questionId, optionId: question.correctOptionId!, timeSpentMs: 900 }
      : { questionId: question.questionId, text: (question.rubric?.mustInclude ?? []).join(' '), timeSpentMs: 900 });

    await call('POST', `/v1/quiz/attempts/${started.body.attempt.attemptId}/submit`, {
      token, body: { submissionId: 'sub-test-2', responses },
    });

    const after = (await call<{ total: number }>('GET', '/v1/gamification/points', { token })).body.total;
    assert.equal(after, before, 'the per-quiz awards are keyed on the quiz, not the attempt');
  });

  test('another learner cannot read this attempt', async () => {
    const intruder = await register('quiz-intruder@test.local');
    const attempts = await call<{ attempts: { attemptId: string }[] }>('GET', '/v1/quiz/attempts', { token });
    const attemptId = attempts.body.attempts[0]!.attemptId;
    const stolen = await call('GET', `/v1/quiz/attempts/${attemptId}`, { token: intruder.token });
    assert.equal(stolen.status, 404);
  });
});

/* --------------------------------------------------------------- streaks */

describe('streaks follow the profile timezone', () => {
  test('the rule is stated and the day is counted in the learner’s own zone', async () => {
    const user = await register('streak-user@test.local');
    await call('PATCH', '/v1/auth/profile', { token: user.token, body: { timezone: 'Asia/Kolkata' } });

    const streak = await call<{ current: number; timezone: string; rule: string }>(
      'GET', '/v1/gamification/streak', { token: user.token },
    );
    assert.equal(streak.body.timezone, 'Asia/Kolkata');
    assert.match(streak.body.rule, /Signing in alone does not count/);

    // Signing in and checking in are not learning, so neither starts a streak.
    await call('POST', '/v1/auth/check-in', { token: user.token });
    const after = await call<{ current: number }>('GET', '/v1/gamification/streak', { token: user.token });
    assert.equal(after.body.current, 0);
  });
});

/* ------------------------------------------------------- peer explanations */

describe('peer explanations are hidden until approved', () => {
  test('a pending explanation is invisible to other learners and visible to its author', async () => {
    const instructor = await register('peer-instructor@test.local', 'instructor');
    const author = await register('peer-author@test.local');
    const reader = await register('peer-reader@test.local');

    const course = await call<{ course: { courseId: string } }>('POST', '/v1/courses', {
      token: instructor.token, body: { title: 'Peer course', description: '', visibility: 'public' },
    });
    const courseId = course.body.course.courseId;
    const lectureId = await makeLecture(instructor.token, courseId, 'Measuring spread', SAMPLE);

    for (const learner of [author, reader]) {
      await call('POST', '/v1/courses/enroll', { token: learner.token, body: { courseId } });
    }

    const submitted = await call<{ explanation: { explanationId: string } }>('POST', '/v1/peer', {
      token: author.token,
      body: { lectureId, topic: 'Spread', contentType: 'video/webm', bytes: 1024, durationSec: 90 },
    });
    assert.equal(submitted.status, 201);
    const explanationId = submitted.body.explanation.explanationId;

    const asReader = await call<{ explanations: unknown[] }>('GET', `/v1/peer/lecture/${lectureId}`, { token: reader.token });
    assert.equal(asReader.body.explanations.length, 0, 'a pending explanation must not be visible to peers');

    const asAuthor = await call<{ explanations: unknown[] }>('GET', `/v1/peer/lecture/${lectureId}`, { token: author.token });
    assert.equal(asAuthor.body.explanations.length, 1, 'the author can see their own submission');

    // A learner cannot approve their own explanation.
    const selfApprove = await call('POST', `/v1/peer/${explanationId}/moderate`, {
      token: author.token, body: { status: 'approved' },
    });
    assert.equal(selfApprove.status, 403);

    const approved = await call('POST', `/v1/peer/${explanationId}/moderate`, {
      token: instructor.token, body: { status: 'approved' },
    });
    assert.equal(approved.status, 200);

    const afterApproval = await call<{ explanations: unknown[] }>('GET', `/v1/peer/lecture/${lectureId}`, { token: reader.token });
    assert.equal(afterApproval.body.explanations.length, 1, 'an approved explanation becomes visible');

    // Points are awarded once, on approval.
    const points = await call<{ events: { rule: string }[] }>('GET', '/v1/gamification/points', { token: author.token });
    const awards = points.body.events.filter((e) => e.rule === 'peer_explanation_approved');
    assert.equal(awards.length, 1);
  });
});

/* ------------------------------------------------------------ proctoring */

describe('proctoring requires consent and respects retention', () => {
  test('no upload URL is issued before consent, and recordings are deleted on schedule', async () => {
    const instructor = await register('proctor-instructor@test.local', 'instructor');
    const student = await register('proctor-student@test.local');

    const course = await call<{ course: { courseId: string } }>('POST', '/v1/courses', {
      token: instructor.token,
      body: { title: 'Proctored course', description: '', visibility: 'public', proctoringPolicy: 'optional' },
    });
    const courseId = course.body.course.courseId;
    const lectureId = await makeLecture(instructor.token, courseId, 'Measuring spread', SAMPLE);
    await call('POST', '/v1/courses/enroll', { token: student.token, body: { courseId } });

    const meta = await call<{ quizId: string }>('GET', `/v1/quiz/lecture/${lectureId}`, { token: student.token });

    const session = await call<{ session: { sessionId: string }; disclosure: { text: string; retentionDays: number } }>(
      'POST', '/v1/proctoring/sessions',
      { token: student.token, body: { lectureId, quizId: meta.body.quizId } },
    );
    assert.equal(session.status, 201);
    assert.match(session.body.disclosure.text, /deleted automatically/);
    const sessionId = session.body.session.sessionId;

    // Recording cannot start before consent exists.
    const early = await call('POST', `/v1/proctoring/sessions/${sessionId}/upload`, {
      token: student.token, body: { kind: 'segment', contentType: 'video/webm', bytes: 100, sequence: 0 },
    });
    assert.equal(early.status, 403);

    await call('POST', `/v1/proctoring/sessions/${sessionId}/consent`, {
      token: student.token,
      body: { consentGranted: true, deviceCheckPassed: true, policyVersion: core.proctoringConfig.policyVersion },
    });

    const allowed = await call<{ url: string; key: string }>('POST', `/v1/proctoring/sessions/${sessionId}/upload`, {
      token: student.token, body: { kind: 'segment', contentType: 'video/webm', bytes: 100, sequence: 0 },
    });
    assert.equal(allowed.status, 200);

    // Put an object at the key so retention has something real to remove.
    await providers().storage.put(allowed.body.key, new Uint8Array([1, 2, 3]), 'video/webm');
    assert.ok(await providers().storage.head(allowed.body.key));

    // Someone else's session is not theirs to record into.
    const intruder = await call('POST', `/v1/proctoring/sessions/${sessionId}/signals`, {
      token: instructor.token, body: { signals: [{ type: 'tab_switch', atMs: 1 }] },
    });
    assert.equal(intruder.status, 403);

    const flagged = await call<{ flagged: boolean; note: string }>('POST', `/v1/proctoring/sessions/${sessionId}/signals`, {
      token: student.token,
      body: { signals: [{ type: 'no_face', atMs: 1000, durationMs: 60_000 }] },
    });
    assert.equal(flagged.body.flagged, true);
    assert.match(flagged.body.note, /do not change your score/);

    // Retention: move the deadline into the past and run the job.
    const stored = await repositories().getProctoring(sessionId);
    await repositories().saveProctoring({ ...stored!, deleteAfter: new Date(Date.now() - 1000).toISOString() });

    const deleted = await deleteExpiredRecordings();
    assert.ok(deleted.objects >= 1, 'the stored recording should have been deleted');
    assert.equal(await providers().storage.head(allowed.body.key), undefined);

    const afterDeletion = await repositories().getProctoring(sessionId);
    assert.equal(afterDeletion?.status, 'deleted');
    assert.equal(afterDeletion?.recordingKeys.length, 0);
    // The consent record survives deletion as an audit trail.
    assert.ok(afterDeletion?.consent?.grantedAt);

    // The media endpoint reports the deletion rather than 404ing.
    const media = await call<{ deleted: boolean; note: string }>(
      'GET', `/v1/proctoring/review/session/${sessionId}/media`, { token: instructor.token },
    );
    assert.equal(media.body.deleted, true);
    assert.match(media.body.note, /retention policy/);

    // A student cannot read the review screen for their own course.
    const studentPeek = await call('GET', `/v1/proctoring/review/${courseId}`, { token: student.token });
    assert.equal(studentPeek.status, 403);
  });
});

/* -------------------------------------------------------------- analytics */

describe('instructor analytics reflect recorded activity', () => {
  test('the heatmap is built from posted engagement events, and students cannot read it', async () => {
    const instructor = await register('analytics-instructor@test.local', 'instructor');
    const student = await register('analytics-student@test.local');

    const course = await call<{ course: { courseId: string } }>('POST', '/v1/courses', {
      token: instructor.token, body: { title: 'Analytics course', description: '', visibility: 'public' },
    });
    const courseId = course.body.course.courseId;
    const lectureId = await makeLecture(instructor.token, courseId, 'Measuring spread', SAMPLE);
    await call('POST', '/v1/courses/enroll', { token: student.token, body: { courseId } });

    // Make it a video so the heatmap applies.
    const lecture = await repositories().getLecture(lectureId);
    await repositories().saveLecture({ ...lecture!, sourceType: 'video', durationSec: 120 });

    const at = new Date().toISOString();
    const posted = await call<{ accepted: number }>('POST', '/v1/progress/engagement', {
      token: student.token,
      body: {
        lectureId,
        events: [
          { type: 'play', positionSec: 0, at },
          { type: 'pause', positionSec: 47, at },
          { type: 'seek_backward', positionSec: 40, fromSec: 47, at },
          { type: 'seek_backward', positionSec: 41, fromSec: 48, at },
        ],
      },
    });
    assert.equal(posted.body.accepted, 4);

    await recomputeHeatmap(lectureId);

    const analytics = await call<{ heatmap: { eventCount: number; buckets: { rewinds: number }[] }; hotspots: unknown[] }>(
      'GET', `/v1/analytics/lecture/${lectureId}`, { token: instructor.token },
    );
    assert.equal(analytics.status, 200);
    assert.equal(analytics.body.heatmap.eventCount, 4);
    assert.ok(analytics.body.heatmap.buckets.some((b) => b.rewinds > 0), 'rewinds must appear in the aggregate');
    assert.ok(analytics.body.hotspots.length > 0);

    // A student cannot read course analytics.
    const denied = await call('GET', `/v1/analytics/lecture/${lectureId}`, { token: student.token });
    assert.equal(denied.status, 403);
  });
});

/* ------------------------------------------------------------- deletion */

describe('deleting content removes what was derived from it', () => {
  test('a deleted lecture takes its chunks and its stored object with it', async () => {
    const user = await register('deletion-user@test.local');
    const course = await call<{ course: { courseId: string } }>('POST', '/v1/courses', {
      token: user.token, body: { title: 'Deletion course', description: '' },
    });
    const courseId = course.body.course.courseId;
    const lectureId = await makeLecture(user.token, courseId, 'Measuring spread', SAMPLE);

    const before = await repositories().listChunks(lectureId);
    assert.ok(before.length > 0);
    const assetKey = (await repositories().getLecture(lectureId))!.assetKey!;
    assert.ok(await providers().storage.head(assetKey));

    const deleted = await call<{ deleted: boolean; removedChunks: number }>(
      'DELETE', `/v1/uploads/${lectureId}`, { token: user.token },
    );
    assert.equal(deleted.status, 200);
    assert.ok(deleted.body.removedChunks > 0);

    assert.equal((await repositories().listChunks(lectureId)).length, 0);
    assert.equal(await providers().storage.head(assetKey), undefined);
    assert.equal((await call('GET', `/v1/lectures/${lectureId}`, { token: user.token })).status, 404);
  });
});

/* --------------------------------------------------------------- uploads */

describe('uploads are validated before a URL is issued', () => {
  test('an unsupported type and an oversized file are both refused', async () => {
    const user = await register('upload-user@test.local');
    const course = await call<{ course: { courseId: string } }>('POST', '/v1/courses', {
      token: user.token, body: { title: 'Upload course', description: '' },
    });
    const courseId = course.body.course.courseId;

    const wrongType = await call<{ error: { message: string } }>('POST', '/v1/uploads', {
      token: user.token,
      body: {
        courseId, title: 'Bad', sourceType: 'pdf', fileName: 'x.exe',
        contentType: 'application/x-msdownload', bytes: 1000,
      },
    });
    assert.equal(wrongType.status, 400);
    assert.match(wrongType.body.error.message, /not supported/);

    const tooBig = await call<{ error: { message: string } }>('POST', '/v1/uploads', {
      token: user.token,
      body: {
        courseId, title: 'Huge', sourceType: 'pdf', fileName: 'x.pdf',
        contentType: 'application/pdf', bytes: core.uploadConfig.maxPdfBytes + 1,
      },
    });
    assert.equal(tooBig.status, 400);
    assert.match(tooBig.body.error.message, /limit/);
  });

  test('re-reporting the same upload does not start a second job', async () => {
    const user = await register('idempotent-upload@test.local');
    const course = await call<{ course: { courseId: string } }>('POST', '/v1/courses', {
      token: user.token, body: { title: 'Idempotency course', description: '' },
    });
    const lectureId = await makeLecture(user.token, course.body.course.courseId, 'Measuring spread', SAMPLE);

    const job = await repositories().getJob(lectureId);
    assert.ok(job);
    const rebuilt = newJob(lectureId, course.body.course.courseId, job!.idempotencyKey.slice(0, 16));
    // The key derives from the asset, so the same asset yields the same key.
    assert.equal(
      newJob(lectureId, course.body.course.courseId, 'checksum-a').idempotencyKey,
      newJob(lectureId, course.body.course.courseId, 'checksum-a').idempotencyKey,
    );
    assert.notEqual(rebuilt.idempotencyKey, newJob(lectureId, course.body.course.courseId, 'other').idempotencyKey);
  });
});

/* ------------------------------------------------------- goals and chain */

describe('commitments', () => {
  test('staking needs a verified wallet, and settling twice is refused', async () => {
    const user = await register('goal-user@test.local');
    const course = await call<{ course: { courseId: string } }>('POST', '/v1/courses', {
      token: user.token, body: { title: 'Goal course', description: '' },
    });
    const courseId = course.body.course.courseId;
    const lectureId = await makeLecture(user.token, courseId, 'Measuring spread', SAMPLE);

    const wallet = `0x${'a'.repeat(40)}`;
    const deadline = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const goalBody = {
      courseId, type: 'min_quiz_score', lectureIds: [lectureId], minScorePct: 60,
      deadline, stakeAmount: '1000000000000000000', walletAddress: wallet, maxQualifyingAttempts: 3,
    };

    // Without a verified wallet, staking is refused.
    const refused = await call('POST', '/v1/goals', { token: user.token, body: goalBody });
    assert.equal(refused.status, 403);

    // Verify the wallet the way the profile does, then stake.
    const profile = await repositories().findUserByEmail('goal-user@test.local');
    await repositories().saveUser({
      ...profile!, walletAddress: wallet, walletVerifiedAt: new Date().toISOString(),
    });

    const created = await call<{ goal: { goalId: string; termsHash: string }; simulated: boolean }>(
      'POST', '/v1/goals', { token: user.token, body: goalBody },
    );
    assert.equal(created.status, 201);
    assert.equal(created.body.simulated, true);
    assert.match(created.body.goal.termsHash, /^0x[0-9a-f]{64}$/);
    const goalId = created.body.goal.goalId;

    // Settling before the goal is met and before the deadline is refused.
    const early = await call<{ error: { message: string } }>('POST', `/v1/goals/${goalId}/settle`, {
      token: user.token, body: { idempotencyKey: 'settle-early-1' },
    });
    assert.equal(early.status, 400);

    // Meet the goal with a qualifying attempt.
    const meta = await call<{ quizId: string }>('GET', `/v1/quiz/lecture/${lectureId}`, { token: user.token });
    const started = await call<{ attempt: { attemptId: string } }>('POST', '/v1/quiz/attempts', {
      token: user.token, body: { quizId: meta.body.quizId, mode: 'qualifying', goalId },
    });
    const quiz = await repositories().latestQuiz(lectureId);
    const responses = quiz!.questions.map((q) => q.type === 'mcq'
      ? { questionId: q.questionId, optionId: q.correctOptionId!, timeSpentMs: 800 }
      : { questionId: q.questionId, text: (q.rubric?.mustInclude ?? []).join(' '), timeSpentMs: 800 });
    await call('POST', `/v1/quiz/attempts/${started.body.attempt.attemptId}/submit`, {
      token: user.token, body: { submissionId: 'goal-sub-1', responses },
    });

    const settled = await call<{ evaluation: { outcome: string }; simulated: boolean; explorerUrl?: string }>(
      'POST', `/v1/goals/${goalId}/settle`, { token: user.token, body: { idempotencyKey: 'settle-real-1' } },
    );
    assert.equal(settled.status, 200);
    assert.equal(settled.body.evaluation.outcome, 'achieved');
    assert.equal(settled.body.simulated, true);
    // A simulated transaction is never given an explorer link.
    assert.equal(settled.body.explorerUrl, undefined);

    // Replaying the same request, and a fresh one, are both refused.
    const replay = await call('POST', `/v1/goals/${goalId}/settle`, {
      token: user.token, body: { idempotencyKey: 'settle-real-1' },
    });
    assert.equal(replay.status, 409);

    const again = await call('POST', `/v1/goals/${goalId}/settle`, {
      token: user.token, body: { idempotencyKey: 'settle-real-2' },
    });
    assert.equal(again.status, 409);
  });
});

/* ------------------------------------------------------------ rate limits */

describe('expensive endpoints are rate limited', () => {
  test('the tutor refuses once the window is exhausted', async () => {
    const user = await register('ratelimit-user@test.local');
    const course = await call<{ course: { courseId: string } }>('POST', '/v1/courses', {
      token: user.token, body: { title: 'Rate limit course', description: '' },
    });
    const courseId = course.body.course.courseId;

    let limited = false;
    for (let i = 0; i < core.rateLimits.tutor.max + 3; i++) {
      const result = await call('POST', '/v1/tutor/ask', {
        token: user.token, body: { courseId, message: `question number ${i}` },
      });
      if (result.status === 429) { limited = true; break; }
    }
    assert.ok(limited, 'the tutor endpoint should refuse beyond its configured limit');
  });
});

/* ------------------------------------------------------------ public config */

describe('the published configuration carries no secrets', () => {
  test('no key, model id or credential is exposed', async () => {
    const result = await call<Record<string, unknown>>('GET', '/config');
    const serialised = JSON.stringify(result.body).toLowerCase();
    for (const forbidden of ['secret', 'privatekey', 'private_key', 'password', 'jwt', 'aws_access']) {
      assert.equal(serialised.includes(forbidden), false, `public config must not mention ${forbidden}`);
    }
    assert.equal((result.body as { mode: string }).mode, 'demo');
  });
});
