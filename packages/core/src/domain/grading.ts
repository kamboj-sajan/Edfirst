/**
 * Server-side grading. The answer key never leaves this process before a
 * submission is recorded — see `redactQuestion`.
 */
import type {
  Attempt, AttemptResponse, PublicQuestion, Question, Quiz,
} from '../types.js';

export function redactQuestion(q: Question): PublicQuestion {
  const { correctOptionId: _c, rubric: _r, explanation: _e, ...rest } = q;
  return rest;
}

export function redactQuiz(quiz: Quiz): Omit<Quiz, 'questions' | 'rejected'> & { questions: PublicQuestion[] } {
  const { questions, rejected: _rej, ...rest } = quiz;
  return { ...rest, questions: questions.map(redactQuestion) };
}

const normaliseText = (s: string): string =>
  s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

const tokens = (s: string): string[] => normaliseText(s).split(' ').filter(Boolean);

/**
 * Rubric grading for short answers.
 *
 * A term counts as present when it appears as a phrase, or when every word of
 * a multi-word term appears. Partial coverage yields partial credit and, in
 * the uncertain band, marks the response for instructor review rather than
 * guessing. Nothing here auto-fails a student on a near miss.
 */
export function gradeShortAnswer(
  answer: string,
  rubric: NonNullable<Question['rubric']>,
): { awarded: number; maxScore: number; needsReview: boolean; feedback: string; matched: string[]; missing: string[] } {
  const hay = ` ${normaliseText(answer)} `;
  const words = new Set(tokens(answer));
  const hit = (term: string): boolean => {
    const t = normaliseText(term);
    if (!t) return false;
    if (hay.includes(` ${t} `)) return true;
    const parts = t.split(' ');
    return parts.length > 1 && parts.every((p) => words.has(p));
  };

  const matched = rubric.mustInclude.filter(hit);
  const missing = rubric.mustInclude.filter((t) => !hit(t));
  const anyOfHit = (rubric.anyOf ?? []).some(hit);

  const required = rubric.mustInclude.length;
  let ratio = required === 0 ? (anyOfHit ? 1 : 0) : matched.length / required;
  if (anyOfHit && required > 0) ratio = Math.min(1, ratio + 0.15);

  const tooShort = tokens(answer).length < 3;
  const awarded = Math.round(rubric.maxScore * ratio * 100) / 100;

  // Any answer that earns partial credit without clearly meeting the rubric is
  // uncertain by definition, so it goes to a human rather than being guessed at.
  const needsReview = !tooShort && ratio > 0 && ratio < 0.8;

  const feedback = ratio >= 0.8
    ? 'Covers the expected points.'
    : missing.length
      ? `Consider also covering: ${missing.join(', ')}.`
      : 'Partially covered.';

  return { awarded, maxScore: rubric.maxScore, needsReview, feedback, matched, missing };
}

export interface GradedAttempt {
  responses: AttemptResponse[];
  score: number;
  maxScore: number;
  scorePct: number;
  topicBreakdown: { topic: string; correct: number; total: number }[];
  needsReview: boolean;
}

/** Grades a whole submission. Unanswered questions score zero, never negative. */
export function gradeAttempt(quiz: Quiz, submitted: AttemptResponse[]): GradedAttempt {
  const byId = new Map(submitted.map((r) => [r.questionId, r]));
  const responses: AttemptResponse[] = [];
  const topics = new Map<string, { correct: number; total: number }>();
  let score = 0;
  let maxScore = 0;
  let needsReview = false;

  for (const q of quiz.questions) {
    const given = byId.get(q.questionId);
    const bucket = topics.get(q.topic) ?? { correct: 0, total: 0 };
    bucket.total += 1;

    if (q.type === 'mcq') {
      const correct = !!given?.optionId && given.optionId === q.correctOptionId;
      const qMax = 1;
      maxScore += qMax;
      if (correct) { score += qMax; bucket.correct += 1; }
      responses.push({
        questionId: q.questionId,
        optionId: given?.optionId,
        timeSpentMs: given?.timeSpentMs ?? 0,
        correct,
        awarded: correct ? qMax : 0,
        maxScore: qMax,
        feedback: correct ? 'Correct.' : 'Incorrect.',
      });
    } else {
      const rubric = q.rubric ?? { mustInclude: [], maxScore: 1 };
      const result = given?.text ? gradeShortAnswer(given.text, rubric) : {
        awarded: 0, maxScore: rubric.maxScore, needsReview: false,
        feedback: 'No answer given.', matched: [], missing: rubric.mustInclude,
      };
      maxScore += result.maxScore;
      score += result.awarded;
      const passed = result.awarded >= result.maxScore * 0.8;
      if (passed) bucket.correct += 1;
      if (result.needsReview) needsReview = true;
      responses.push({
        questionId: q.questionId,
        text: given?.text,
        timeSpentMs: given?.timeSpentMs ?? 0,
        correct: passed,
        awarded: result.awarded,
        maxScore: result.maxScore,
        needsReview: result.needsReview,
        feedback: result.feedback,
      });
    }
    topics.set(q.topic, bucket);
  }

  const scorePct = maxScore === 0 ? 0 : Math.round((score / maxScore) * 1000) / 10;
  return {
    responses,
    score: Math.round(score * 100) / 100,
    maxScore,
    scorePct,
    topicBreakdown: [...topics.entries()].map(([topic, v]) => ({ topic, ...v })),
    needsReview,
  };
}

/** Topics the student did poorly on, queued for scheduled review. */
export function weakTopics(attempt: GradedAttempt, thresholdPct = 60): string[] {
  return attempt.topicBreakdown
    .filter((t) => t.total > 0 && (t.correct / t.total) * 100 < thresholdPct)
    .map((t) => t.topic);
}

export function attemptScorePct(attempt: Attempt): number {
  if (attempt.score === undefined || !attempt.maxScore) return 0;
  return Math.round((attempt.score / attempt.maxScore) * 1000) / 10;
}
