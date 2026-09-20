/**
 * Generated questions are not trusted. Anything malformed, ambiguous or
 * unanswerable from the source is rejected before the quiz is published.
 */
import type { Question, SourceRef } from '../types.js';

export interface ValidationIssue { questionId?: string; reason: string }

const MIN_OPTIONS = 3;
const MAX_OPTIONS = 6;

function refValid(ref: SourceRef | undefined): boolean {
  if (!ref || !ref.lectureId) return false;
  if (ref.type === 'page') return typeof ref.page === 'number' && ref.page >= 1;
  if (ref.type === 'timestamp') return typeof ref.timeSec === 'number' && ref.timeSec >= 0;
  return false;
}

export function validateQuestion(q: Question): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const push = (reason: string) => issues.push({ questionId: q.questionId, reason });

  if (!q.questionId) push('missing question id');
  if (!q.text || q.text.trim().length < 10) push('question text too short to be answerable');
  if (!q.topic) push('missing topic');
  if (!['easy', 'medium', 'hard'].includes(q.difficulty)) push('invalid difficulty');
  if (!q.explanation || q.explanation.trim().length < 10) push('missing explanation');
  if (!refValid(q.sourceRef)) push('missing or invalid source reference');

  if (q.type === 'mcq') {
    const opts = q.options ?? [];
    if (opts.length < MIN_OPTIONS) push(`fewer than ${MIN_OPTIONS} options`);
    if (opts.length > MAX_OPTIONS) push(`more than ${MAX_OPTIONS} options`);
    const texts = opts.map((o) => o.text.trim().toLowerCase());
    if (new Set(texts).size !== texts.length) push('duplicate options');
    if (texts.some((t) => t.length === 0)) push('empty option');
    if (new Set(opts.map((o) => o.optionId)).size !== opts.length) push('duplicate option ids');
    if (!q.correctOptionId) push('no correct answer recorded');
    else if (!opts.some((o) => o.optionId === q.correctOptionId)) push('correct answer is not among the options');
    // "All of the above" style options make a single-answer MCQ ambiguous.
    if (texts.some((t) => /\ball (of the )?above\b|\bnone (of the )?above\b|\bboth (a|b)\b/.test(t))) {
      push('ambiguous option referring to other options');
    }
    // Two options that differ only by whitespace/punctuation are ambiguous.
    const squashed = texts.map((t) => t.replace(/[^a-z0-9]/g, ''));
    if (new Set(squashed).size !== squashed.length) push('options are not meaningfully distinct');
  } else if (q.type === 'short') {
    const r = q.rubric;
    if (!r) push('short answer question without a rubric');
    else {
      if (!Array.isArray(r.mustInclude) || r.mustInclude.length === 0) push('rubric has no required points');
      if (!(r.maxScore > 0)) push('rubric maxScore must be positive');
    }
    if (q.options && q.options.length) push('short answer question must not carry options');
  } else {
    push('unsupported question type');
  }

  return issues;
}

export interface QuizValidationResult {
  accepted: Question[];
  rejected: { reason: string; raw: unknown }[];
}

/** Also drops near-duplicate questions, which otherwise pad a generated quiz. */
export function validateQuestions(questions: Question[]): QuizValidationResult {
  const accepted: Question[] = [];
  const rejected: { reason: string; raw: unknown }[] = [];
  const seen = new Set<string>();

  for (const q of questions) {
    const issues = validateQuestion(q);
    if (issues.length) {
      rejected.push({ reason: issues.map((i) => i.reason).join('; '), raw: q });
      continue;
    }
    const fingerprint = q.text.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 80);
    if (seen.has(fingerprint)) {
      rejected.push({ reason: 'duplicate question text', raw: q });
      continue;
    }
    seen.add(fingerprint);
    accepted.push(q);
  }
  return { accepted, rejected };
}
