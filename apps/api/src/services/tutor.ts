/**
 * The source-grounded tutor.
 *
 * The model searches for its own evidence: it is seeded with one ordinary
 * retrieval and given a toolkit it can call to look further, iterating until it
 * has enough or gives up. Both guarantees survive that.
 *
 * Entitlements are applied inside every tool rather than once here, so a model
 * choosing its own queries cannot reach material the caller may not read. And
 * citations are validated against the union of everything the tools actually
 * returned, so a reference the model invents is dropped no matter which step it
 * claims found it. If nothing supports an answer, the tutor still says so.
 *
 * `tutorTools.ts` holds the toolkit and the budget that bounds it.
 */
import type { Citation, Principal, TutorMessage, UserProfile } from '@edfirst/core';
import { agentEvidence, boundContext, newId, toCitation, validateCitations } from '@edfirst/core';
import { repositories } from '../repos/index.js';
import { providers } from './providers.js';
import { asEvidence, buildToolkit, toolkitScope } from './tutorTools.js';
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

  // The toolkit is bound to this caller's entitlements and enforces them inside
  // every tool, because the model chooses its own queries from here on.
  const { toolkit, seed, trace } = await buildToolkit({
    scope: await toolkitScope(input.principal, input.lectureId),
    question: input.question,
    questionEmbedding,
  });

  const generated = await p.generation.answerWithTools({
    question: input.question,
    history,
    seed: asEvidence(boundContext(seed)),
    language,
  }, toolkit);

  // Validated against everything the tools actually returned across every step,
  // so a multi-step search cannot widen what may be cited.
  const gathered = agentEvidence(trace());
  const citations: Citation[] = generated.insufficientEvidence
    ? []
    : generated.citedChunkIds.length
      ? validateCitations(generated.citedChunkIds, gathered)
      : gathered.slice(0, 2).map((s) => toCitation(s.chunk));

  const question: TutorMessage = {
    messageId: newId('msg'), conversationId, role: 'user', content: input.question,
    language, createdAt: now, embedding: questionEmbedding,
  };
  const answer: TutorMessage = {
    messageId: newId('msg'), conversationId, role: 'assistant',
    content: generated.answer,
    citations,
    insufficientEvidence: generated.insufficientEvidence,
    steps: trace().steps,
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
