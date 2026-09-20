/**
 * Demo seeding.
 *
 * This does not insert pre-baked notes and quizzes. It uploads the sample
 * assets and then runs the *real* pipeline over them, so what a reviewer sees
 * is what the code actually produces: an outline derived from the document's
 * own headings, notes quoting its own sentences, and quiz answers computed from
 * its own table and chart.
 *
 * The activity around that material — other learners' attempts, their tutor
 * questions, the engagement events behind the heatmap, the flagged proctoring
 * session — is seeded, and is labelled as seeded wherever it is shown.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  Attempt, Course, EngagementEvent, Lecture, PeerExplanation, ProctoringSession,
  UserProfile, VisualAnalysis,
} from '@edfirst/core';
import {
  gradeAttempt, idempotencyKey, localDate, newId, proctoringConfig,
  proctoringDisclosure, sha256Hex,
} from '@edfirst/core';
import { embedText } from '@edfirst/providers-demo';
import { config } from './config.js';
import { logger } from './logger.js';
import { FileDocumentStore, repositories } from './repos/index.js';
import { providers } from './services/providers.js';
import { pdfFigureKey, newJob, runPipeline } from './services/pipeline.js';
import { hashPassword } from './auth/index.js';
import { applyProgress, award, recordActivity } from './services/gamification.js';
import { recomputeQuestionAnalytics, recomputeHeatmap } from './services/analytics.js';
import { recomputeConfusion } from './services/insights.js';
import { rebuildLeaderboards } from './services/leaderboards.js';
import { prepareGoal, submitGoal } from './services/goals.js';
import { ask } from './services/tutor.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const assetDir = path.resolve(here, '../../../seed/assets');

const DEMO_PASSWORD = process.env.EDFIRST_DEMO_PASSWORD ?? 'LearnSmarter2026';

interface SeedPerson {
  key: string; email: string; displayName: string;
  role: UserProfile['role']; timezone: string; language: string;
}

const PEOPLE: SeedPerson[] = [
  { key: 'student', email: 'student@edfirst.demo', displayName: 'Asha Menon', role: 'student', timezone: 'Asia/Kolkata', language: 'en' },
  { key: 'instructor', email: 'instructor@edfirst.demo', displayName: 'Dr Priya Raman', role: 'instructor', timezone: 'Asia/Kolkata', language: 'en' },
  { key: 'admin', email: 'admin@edfirst.demo', displayName: 'Sam Okafor', role: 'admin', timezone: 'UTC', language: 'en' },
  { key: 'peer1', email: 'rahul@edfirst.demo', displayName: 'Rahul Iyer', role: 'student', timezone: 'Asia/Kolkata', language: 'en' },
  { key: 'peer2', email: 'lena@edfirst.demo', displayName: 'Lena Fischer', role: 'student', timezone: 'Europe/Berlin', language: 'en' },
  { key: 'peer3', email: 'marco@edfirst.demo', displayName: 'Marco Silva', role: 'student', timezone: 'Europe/Lisbon', language: 'en' },
  { key: 'peer4', email: 'yuki@edfirst.demo', displayName: 'Yuki Tanaka', role: 'student', timezone: 'Asia/Tokyo', language: 'en' },
];

const daysAgo = (n: number, hour = 10): string => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString();
};

/**
 * An instant exactly `n` calendar days before now, keeping the time of day.
 *
 * Streaks are counted in the learner's own local days, so backdating has to
 * preserve local time-of-day. Pinning a fixed UTC hour would land on the wrong
 * local date for anyone far from UTC — which is exactly the bug this avoids.
 */
const localDaysAgo = (n: number): Date => new Date(Date.now() - n * 86_400_000);

async function createPerson(person: SeedPerson): Promise<UserProfile> {
  const repos = repositories();
  const existing = await repos.findUserByEmail(person.email);
  if (existing) return existing;

  const userId = newId('usr');
  const { hash, salt } = await hashPassword(DEMO_PASSWORD);
  await repos.saveCredential({
    email: person.email, userId, passwordHash: hash, salt,
    verified: true, createdAt: daysAgo(30),
  });

  const profile: UserProfile = {
    userId, email: person.email, displayName: person.displayName, role: person.role,
    preferredLanguage: person.language, timezone: person.timezone,
    interests: ['statistics', 'data literacy'],
    leaderboardVisible: true, emailVerified: true,
    createdAt: daysAgo(30), updatedAt: daysAgo(30),
  };
  await repos.saveUser(profile);
  return profile;
}

async function uploadAsset(key: string, file: string, contentType: string): Promise<number> {
  const bytes = await fs.readFile(path.join(assetDir, file));
  await providers().storage.put(key, new Uint8Array(bytes), contentType);
  return bytes.length;
}

async function createLecture(input: {
  course: Course; instructor: UserProfile; title: string; description: string;
  sourceType: Lecture['sourceType']; file: string; contentType: string; order: number;
  extra?: (assetKey: string) => Promise<void>;
}): Promise<Lecture> {
  const repos = repositories();
  const lectureId = newId('lec');
  const extension = input.file.split('.').pop();
  const assetKey = `courses/${input.course.courseId}/lectures/${lectureId}/source.${extension}`;
  const bytes = await uploadAsset(assetKey, input.file, input.contentType);
  await input.extra?.(assetKey);

  const lecture: Lecture = {
    lectureId, courseId: input.course.courseId, title: input.title, description: input.description,
    sourceLanguage: 'en', sourceType: input.sourceType, assetKey, contentType: input.contentType,
    bytes, status: 'queued', order: input.order, createdBy: input.instructor.userId,
    createdAt: daysAgo(14), updatedAt: daysAgo(14),
  };
  await repos.saveLecture(lecture);
  await repos.saveAsset({
    assetId: newId('ast'), lectureId, key: assetKey, contentType: input.contentType,
    bytes, checksum: sha256Hex(assetKey + bytes), kind: 'source', createdAt: daysAgo(14),
  });
  await repos.saveJob(newJob(lectureId, input.course.courseId, sha256Hex(assetKey + bytes)));

  logger.info('seed: processing lecture', { lectureId, title: input.title });
  await runPipeline(lectureId);
  return (await repos.getLecture(lectureId))!;
}

export async function seed(): Promise<void> {
  const repos = repositories();
  const p = providers();

  if (p.mode !== 'demo') {
    throw new Error('Seeding is only for demo mode. It would write sample data into your real store.');
  }

  logger.info('seeding EdFirst demo data', { dataDir: config.dataDir });

  /* --------------------------------------------------------- people */
  const people = new Map<string, UserProfile>();
  for (const person of PEOPLE) people.set(person.key, await createPerson(person));
  const student = people.get('student')!;
  const instructor = people.get('instructor')!;

  await repos.savePlatformSettings({
    proctoringPolicy: 'optional', registrationOpen: true, updatedAt: new Date().toISOString(),
  });

  /* --------------------------------------------------------- course */
  const existingCourses = await repos.listCoursesByOwner(instructor.userId);
  if (existingCourses.some((c) => c.title.startsWith('Reading Data'))) {
    logger.info('seed: sample course already exists, nothing to do');
    return;
  }

  const course: Course = {
    courseId: newId('crs'),
    title: 'Reading Data: Summarising and Comparing Distributions',
    description:
      'A short original sample course for the EdFirst demo. Three lectures take you from describing one number well, through summarising a whole distribution, to reading a box plot.',
    ownerId: instructor.userId,
    visibility: 'public',
    language: 'en',
    // Optional, so the proctoring flow can be demonstrated by choice rather
    // than forced on anyone trying the demo.
    proctoringPolicy: 'optional',
    personal: false,
    tags: ['statistics', 'data literacy', 'sample course'],
    createdAt: daysAgo(21), updatedAt: daysAgo(21),
  };
  await repos.saveCourse(course);

  for (const [key, profile] of people) {
    await repos.saveEnrollment({
      courseId: course.courseId, userId: profile.userId,
      role: key === 'instructor' ? 'instructor' : 'student',
      joinedAt: daysAgo(20),
    });
  }

  const manifest = JSON.parse(await fs.readFile(path.join(assetDir, 'manifest.json'), 'utf8')) as {
    chartAnalysis: VisualAnalysis; videoDurationSec: number;
  };

  /* ------------------------------------------------------- lectures */

  const textLecture = await createLecture({
    course, instructor, order: 1,
    title: 'Describing one number well',
    description: 'Centre, spread, and choosing between them.',
    sourceType: 'text', file: 'lesson-describing-one-number.md', contentType: 'text/markdown',
  });

  const pdfLecture = await createLecture({
    course, instructor, order: 2,
    title: 'Summarising and comparing distributions',
    description: 'Measures of centre and spread, with a cohort table and a chart.',
    sourceType: 'pdf', file: 'lesson-summarising-distributions.pdf', contentType: 'application/pdf',
    extra: async (assetKey) => {
      // The demo has no vision model, so the figure's reading is supplied here
      // rather than invented at runtime. The values match the chart this
      // repository generates, which is what makes the tutor's chart answer
      // checkable against the picture on screen.
      const figureKey = `courses/${course.courseId}/lectures/figure-1-mean-score-by-cohort.png`;
      await uploadAsset(figureKey, 'figure-1-mean-score-by-cohort.png', 'image/png');
      for (const page of [3, 4]) {
        await providers().storage.put(
          `${pdfFigureKey(assetKey, page)}.analysis.json`,
          JSON.stringify({ ...manifest.chartAnalysis, page, imageKey: figureKey }),
          'application/json',
        );
      }
    },
  });

  const videoLecture = await createLecture({
    course, instructor, order: 3,
    title: 'Reading a box plot',
    description: 'What each part of a box plot stands for, and how to compare groups with them.',
    sourceType: 'video', file: 'lecture-reading-a-box-plot.mp4', contentType: 'video/mp4',
    extra: async (assetKey) => {
      // Demo mode has no speech recognition; the transcript ships beside the
      // asset, which is the same mechanism an operator would use themselves.
      await uploadAsset(`${assetKey}.transcript.json`, 'lecture-reading-a-box-plot.transcript.json', 'application/json');
      await uploadAsset(`${assetKey}.vtt`, 'lecture-reading-a-box-plot.vtt', 'text/vtt');
    },
  });

  const lectures = [textLecture, pdfLecture, videoLecture];
  for (const lecture of lectures) {
    logger.info('seed: lecture processed', { lectureId: lecture.lectureId, title: lecture.title, status: lecture.status });
  }

  /* ------------------------------------------- attempts and progress */

  const cohort = ['student', 'peer1', 'peer2', 'peer3', 'peer4'].map((k) => people.get(k)!);

  for (const lecture of lectures) {
    const quiz = await repos.latestQuiz(lecture.lectureId);
    if (!quiz) continue;

    for (const [index, person] of cohort.entries()) {
      // A deliberate spread of ability, so the fail-rate ranking has something
      // real to rank. Every response below is graded by the real grader.
      const skill = [0.9, 0.75, 0.6, 0.5, 0.85][index] ?? 0.7;
      const responses = quiz.questions.map((q, qi) => {
        const getsItRight = ((qi * 7 + index * 3) % 10) / 10 < skill;
        if (q.type === 'mcq') {
          const correct = q.options?.find((o) => o.optionId === q.correctOptionId);
          const wrong = q.options?.find((o) => o.optionId !== q.correctOptionId);
          return {
            questionId: q.questionId,
            optionId: (getsItRight ? correct?.optionId : wrong?.optionId) ?? 'a',
            timeSpentMs: 12_000 + qi * 2500 + index * 900,
          };
        }
        const terms = q.rubric?.mustInclude ?? [];
        return {
          questionId: q.questionId,
          text: getsItRight
            ? `This section is mainly about ${terms.join(', ')}, and how each one is used.`
            : `I think it is about ${terms[0] ?? 'the topic'}.`,
          timeSpentMs: 40_000 + index * 3000,
        };
      });

      const graded = gradeAttempt(quiz, responses);
      const attempt: Attempt = {
        attemptId: newId('att'), quizId: quiz.quizId, lectureId: lecture.lectureId,
        courseId: course.courseId, userId: person.userId,
        mode: index === 0 ? 'qualifying' : 'practice',
        quizVersion: quiz.version, scoringRulesVersion: 1,
        startedAt: daysAgo(6 - index, 9), submittedAt: daysAgo(6 - index, 10),
        responses: graded.responses, score: graded.score, maxScore: graded.maxScore,
        topicBreakdown: graded.topicBreakdown, reviewState: 'not_required',
      };
      await repos.saveAttempt(attempt);
    }

    await recomputeQuestionAnalytics(lecture.lectureId);
  }

  // Streak history first: the streak advances on the first qualifying activity
  // of each local day, so backdated days must be recorded before today's.
  // Today's activity below closes each run.
  for (let day = 4; day >= 1; day--) {
    await recordActivity(student, 'quiz_submitted', localDaysAgo(day));
  }
  const peerRunLengths = [4, 3, 1, 2];
  for (const [index, person] of cohort.slice(1).entries()) {
    for (let day = (peerRunLengths[index] ?? 1) - 1; day >= 1; day--) {
      await recordActivity(person, 'quiz_submitted', localDaysAgo(day));
    }
    await recordActivity(person, 'quiz_submitted');
  }

  // The demo student has genuinely covered the first two lectures, so
  // completion is recorded through the same evidence rules the app enforces.
  // The third is left part-watched: that is what the dashboard's
  // "Continue learning" card is for.
  for (const lecture of [textLecture, pdfLecture]) {
    await applyProgress(student, lecture, {
      watchedDeltaSec: lecture.durationSec ?? 0,
      pagesViewed: Array.from({ length: lecture.pageCount ?? 0 }, (_, i) => i + 1),
    });
  }
  await applyProgress(student, videoLecture, {
    watchedDeltaSec: Math.round((videoLecture.durationSec ?? 90) * 0.45),
  });
  for (const person of cohort.slice(1, 3)) {
    await applyProgress(person, videoLecture, { watchedDeltaSec: Math.round((videoLecture.durationSec ?? 90) * 0.9) });
  }

  /* ------------------------------------------- engagement heatmap */

  // Concentrated replays around the two hardest moments of the video, which is
  // what the instructor heatmap is supposed to surface.
  const engagement: EngagementEvent[] = [];
  const hotspots = [32, 47, 63];
  for (const [index, person] of cohort.entries()) {
    engagement.push({
      eventId: newId('evt'), lectureId: videoLecture.lectureId, courseId: course.courseId,
      userId: person.userId, type: 'play', positionSec: 0, at: daysAgo(5 - (index % 4), 11),
    });
    for (const spot of hotspots.slice(0, index === 0 ? 3 : 2)) {
      const at = daysAgo(5 - (index % 4), 11);
      engagement.push({
        eventId: newId('evt'), lectureId: videoLecture.lectureId, courseId: course.courseId,
        userId: person.userId, type: 'pause', positionSec: spot + 2, at,
      });
      engagement.push({
        eventId: newId('evt'), lectureId: videoLecture.lectureId, courseId: course.courseId,
        userId: person.userId, type: 'seek_backward', positionSec: spot - 8, fromSec: spot + 2, at,
      });
    }
    engagement.push({
      eventId: newId('evt'), lectureId: videoLecture.lectureId, courseId: course.courseId,
      userId: person.userId, type: 'seek_forward', positionSec: 78, fromSec: 70,
      at: daysAgo(5 - (index % 4), 11),
    });
  }
  await repos.saveEngagementEvents(engagement);
  await recomputeHeatmap(videoLecture.lectureId);

  /* --------------------------------------------- tutor conversations */

  // Real tutor calls, so the answers and citations in the demo are produced by
  // the same code path a live question uses.
  const seededQuestions: { person: UserProfile; lecture: Lecture; question: string }[] = [
    { person: student, lecture: pdfLecture, question: 'Which cohort has the highest mean quiz score?' },
    { person: student, lecture: pdfLecture, question: 'What does the chart on this page show?' },
    { person: people.get('peer1')!, lecture: pdfLecture, question: 'What is the difference between the interquartile range and the standard deviation?' },
    { person: people.get('peer2')!, lecture: pdfLecture, question: 'Can you explain the interquartile range more simply?' },
    { person: people.get('peer3')!, lecture: pdfLecture, question: 'I do not understand the interquartile range, what is it measuring?' },
    { person: people.get('peer4')!, lecture: pdfLecture, question: 'How is interquartile range different from range?' },
    { person: people.get('peer1')!, lecture: videoLecture, question: 'What do the whiskers on a box plot mean?' },
  ];

  for (const item of seededQuestions) {
    try {
      await ask({
        principal: { userId: item.person.userId, role: item.person.role, email: item.person.email },
        profile: item.person,
        courseId: course.courseId,
        lectureId: item.lecture.lectureId,
        question: item.question,
      });
    } catch (error) {
      logger.warn('seed: tutor question failed', { reason: (error as Error).message });
    }
  }
  for (const lecture of lectures) await recomputeConfusion(lecture.lectureId);

  /* ----------------------------------------------- peer explanation */

  const peerAuthor = people.get('peer1')!;
  const peerId = newId('pex');
  const peerKey = `peer/${course.courseId}/${videoLecture.lectureId}/${peerId}.mp4`;
  await uploadAsset(peerKey, 'lecture-reading-a-box-plot.mp4', 'video/mp4');
  const explanation: PeerExplanation = {
    explanationId: peerId,
    lectureId: videoLecture.lectureId,
    courseId: course.courseId,
    userId: peerAuthor.userId,
    topic: (await repos.latestQuiz(videoLecture.lectureId))?.questions[0]?.topic ?? 'Reading a box plot',
    assetKey: peerKey,
    durationSec: 95,
    transcript:
      'The bit that confused me was the whiskers. They are not the minimum and maximum of the data. They reach as far as the furthest point that is still within one and a half interquartile ranges of the box. Anything past that gets drawn as its own dot, and that dot is an outlier. So a long whisker means the data really does stretch that far, while a dot on its own means one value sits apart from the rest.',
    status: 'approved',
    reviewerId: instructor.userId,
    reviewFeedback: 'Clear, and it names the exact rule. Approved.',
    helpfulVotes: 4,
    reports: 0,
    createdAt: daysAgo(4),
    reviewedAt: daysAgo(3),
  };
  await repos.savePeer(explanation);
  await award(peerAuthor, {
    rule: 'peer_explanation_approved', courseId: course.courseId,
    lectureId: videoLecture.lectureId, submissionId: peerId,
  });
  await repos.grantAchievement({ userId: peerAuthor.userId, code: 'first_approved_explanation', earnedAt: daysAgo(3) });

  /* ------------------------------------------- proctoring (simulated) */

  const flaggedAttempt = (await repos.listAttemptsByUser(people.get('peer3')!.userId))
    .find((a) => a.lectureId === pdfLecture.lectureId);

  if (flaggedAttempt) {
    const session: ProctoringSession = {
      sessionId: newId('prc'),
      attemptId: flaggedAttempt.attemptId,
      userId: flaggedAttempt.userId,
      courseId: course.courseId,
      lectureId: pdfLecture.lectureId,
      consent: {
        grantedAt: daysAgo(3, 9),
        policyVersion: proctoringConfig.policyVersion,
        retentionDays: proctoringConfig.retentionDays,
        disclosure: proctoringDisclosure(proctoringConfig.retentionDays),
      },
      status: 'completed',
      // No camera was ever opened: demo mode records no media at all.
      recordingKeys: [],
      frameKeys: [],
      signals: [
        { type: 'no_face', atMs: 214_000, durationMs: 26_000, source: 'client', detail: 'No face visible' },
        { type: 'tab_switch', atMs: 305_000, source: 'client' },
        { type: 'tab_switch', atMs: 421_000, source: 'client' },
      ],
      flagged: true,
      startedAt: daysAgo(3, 9),
      endedAt: daysAgo(3, 10),
      deleteAfter: new Date(Date.now() + proctoringConfig.retentionDays * 86_400_000).toISOString(),
      simulated: true,
    };
    await repos.saveProctoring(session);
    await repos.saveAttempt({
      ...flaggedAttempt, proctoringSessionId: session.sessionId, flagged: true, reviewState: 'pending',
    });
  }

  /* ---------------------------------------------------------- goal */

  // A verified wallet, because staking requires one. The address is a
  // well-known burn-style test address, never a real account.
  const demoWallet = '0x00000000000000000000000000000000000d3m0a';
  await repos.saveUser({
    ...student, walletAddress: demoWallet, walletVerifiedAt: daysAgo(10),
    updatedAt: new Date().toISOString(),
  });

  try {
    const prepared = await prepareGoal({
      principal: { userId: student.userId, role: student.role, email: student.email },
      profile: { ...student, walletAddress: demoWallet, walletVerifiedAt: daysAgo(10) },
      courseId: course.courseId,
      type: 'min_quiz_score',
      lectureIds: [pdfLecture.lectureId],
      minScorePct: 70,
      deadline: new Date(Date.now() + 9 * 86_400_000).toISOString(),
      stakeAmount: '5000000000000000000',
      walletAddress: demoWallet,
      maxQualifyingAttempts: 3,
    });
    const submitted = await submitGoal(prepared);
    // Confirm the simulated transaction so the goal shows as active.
    await providers().chain.getTransaction(submitted.createTxHash!);
    await repos.saveGoal({ ...submitted, chainStatus: 'active', updatedAt: new Date().toISOString() });
    logger.info('seed: commitment created', { goalId: submitted.goalId, simulated: true });
  } catch (error) {
    logger.warn('seed: commitment could not be created', { reason: (error as Error).message });
  }

  /* -------------------------------------------- streaks and points */

  for (const person of cohort.slice(1)) {
    await award(person, { rule: 'daily_checkin', at: new Date(daysAgo(1, 12)) });
  }
  await award(student, { rule: 'daily_checkin' });

  await rebuildLeaderboards([course.courseId]);

  /* ---------------------------------------------------- store index */

  // Tutor questions and the confusion insight both depend on the chunk index.
  const chunkCounts = await Promise.all(lectures.map(async (l) => (await repos.listChunks(l.lectureId)).length));

  logger.info('seed complete', {
    courseId: course.courseId,
    lectures: lectures.length,
    chunks: chunkCounts.reduce((a, b) => a + b, 0),
    people: people.size,
  });

  console.log(`
EdFirst demo data is ready.

  Course       ${course.title}
  Lectures     ${lectures.map((l) => `${l.title} (${l.status})`).join('\n               ')}

  Sign in with any of these (password: ${DEMO_PASSWORD})
    student@edfirst.demo      Asha Menon — progress, an active commitment, a streak
    instructor@edfirst.demo   Dr Priya Raman — analytics, insights, a flagged attempt to review
    admin@edfirst.demo        Sam Okafor — processing jobs and platform settings

  Everything AI-generated and every blockchain transaction here is produced in
  demo mode and is labelled as simulated in the interface.
`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('dist', 'seed.js'));
if (isMain) {
  void (async () => {
    try {
      if (process.env.EDFIRST_SEED_RESET === '1') {
        const store = repositories().store;
        if (store instanceof FileDocumentStore) {
          await store.reset();
          logger.info('seed: existing local data cleared');
        }
      }
      await seed();
      const store = repositories().store;
      if (store instanceof FileDocumentStore) await store.flush();
      process.exit(0);
    } catch (error) {
      logger.error('seeding failed', { reason: (error as Error).message });
      console.error(error);
      process.exit(1);
    }
  })();
}

export { idempotencyKey, localDate };
