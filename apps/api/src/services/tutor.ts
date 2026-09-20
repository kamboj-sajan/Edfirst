/**
 * The source-grounded tutor.
 *
 * Retrieval is scoped by the caller's own entitlements before ranking, and
 * citations are validated against the chunks that were actually retrieved — so
 * a reference the model invents is dropped rather than shown. If nothing
 * supports an answer, the tutor says so.
 */
import type { Citation, Principal, TutorMessage, UserProfile } from '@edfirst/core';
import {
  boundContext, newId, retrievalConfig, retrieve, toCitation, validateCitations,
} from '@edfirst/core';
import { repositories } from '../repos/index.js';
import { providers } from './providers.js';
import { readableCourses } from './access.js';
import { recordActivity } from './gamification.js';

export interface AskInput {
  principal: Principal;
  profile: UserProfile;
  courseId: string;
  lectureId?: string;
  conversationId?: string;
  question: string;
  language?: string;
}

export interface AskResult {
  conversationId: string;
  question: TutorMessage;
  answer: TutorMessage;
  suggestions: string[];
}

/** Starter questions, drawn from what this lecture actually contains. */
export async function suggestQuestions(lectureId?: string): Promise<string[]> {
  const base = [
    'Explain this concept more simply.',
    'What is the difference between these two definitions?',
    'Summarise the key points of this section.',
  ];
  if (!lectureId) return base;

  const extraction = await repositories().getExtraction(lectureId);
  const extra: string[] = [];
  const chart = extraction?.visuals.find((v) => v.kind === 'chart' && !v.uncertain);
  if (chart) {
    extra.push(`What does the chart “${chart.title ?? 'in this lecture'}” show?`);
    if (chart.axes?.y) extra.push(`Which category has the highest ${chart.axes.y.toLowerCase()}?`);
  }
  const table = extraction?.tables[0];
  if (table) {
    const numericHeader = table.headers.slice(1)[0];
    if (numericHeader) extra.push(`In the table, which row has the highest value in the “${numericHeader}” column?`);
  }
  return [...extra, ...base].slice(0, 5);
}

export async function ask(input: AskInput): Promise<AskResult> {
  const repos = repositories();
  const p = providers();
  const language = input.language ?? input.profile.preferredLanguage;
  const now = new Date().toISOString();

  const conversationId = input.conversationId ?? newId('conv');
  let conversation = await repos.getConversation(input.principal.userId, conversationId);
  if (!conversation) {
    conversation = {
      conversationId,
      userId: input.principal.userId,
      courseId: input.courseId,
      lectureId: input.lectureId,
      title: input.question.slice(0, 80),
      createdAt: now,
      updatedAt: now,
    };
    await repos.saveConversation(conversation);
  }

  const history = (await repos.listMessages(conversationId, 20))
    .map((m) => ({ role: m.role, content: m.content }));

  // The question's embedding is stored with it: confusion detection reuses it
  // instead of re-embedding the whole corpus on every recomputation.
  const embedded = await p.embeddings.embed([input.question]);
  const questionEmbedding = embedded.vectors[0] ?? [];

  const courseIds = await readableCourses(input.principal);
  const chunks = input.lectureId
    ? await repos.listChunks(input.lectureId)
    : (await Promise.all(courseIds.map(async (courseId) => {
        const lectures = await repos.listLectures(courseId);
        const perLecture = await Promise.all(lectures.map((l) => repos.listChunks(l.lectureId)));
        return perLecture.flat();
      }))).flat();

  const scored = boundContext(
    retrieve({
      queryEmbedding: questionEmbedding,
      query: input.question,
      chunks,
      scope: { userId: input.principal.userId, courseIds, lectureId: input.lectureId },
      topK: retrievalConfig.topK,
    }),
  );

  const generated = await p.generation.answer({
    question: input.question,
    history,
    evidence: scored.map((s) => ({
      chunkId: s.chunk.chunkId,
      content: s.chunk.content,
      sourceType: s.chunk.sourceType,
      page: s.chunk.page,
      timeStartSec: s.chunk.timeStartSec,
    })),
    language,
  });

  // Only chunks that were genuinely retrieved may be cited.
  const citations: Citation[] = generated.insufficientEvidence
    ? []
    : generated.citedChunkIds.length
      ? validateCitations(generated.citedChunkIds, scored)
      : scored.slice(0, 2).map((s) => toCitation(s.chunk));

  const question: TutorMessage = {
    messageId: newId('msg'), conversationId, role: 'user', content: input.question,
    language, createdAt: now, embedding: questionEmbedding,
  };
  const answer: TutorMessage = {
    messageId: newId('msg'), conversationId, role: 'assistant',
    content: generated.answer,
    citations,
    insufficientEvidence: generated.insufficientEvidence,
    language,
    origin: generated.origin,
    createdAt: new Date(Date.now() + 1).toISOString(),
  };

  await repos.saveMessage({ ...question, userId: input.principal.userId, courseId: input.courseId, lectureId: input.lectureId });
  await repos.saveMessage({ ...answer, userId: input.principal.userId, courseId: input.courseId, lectureId: input.lectureId });
  await repos.saveConversation({ ...conversation, updatedAt: new Date().toISOString() });

  // Asking about course material is genuine study activity.
  await recordActivity(input.profile, 'tutor_question');

  return {
    conversationId,
    // The stored question carries an embedding; the client has no use for it.
    question: { ...question, embedding: undefined },
    answer,
    suggestions: await suggestQuestions(input.lectureId),
  };
}
