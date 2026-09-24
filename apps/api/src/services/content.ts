/**
 * Translation and narrated audio.
 *
 * Both are cached by *source version*, so a regenerated lecture invalidates its
 * translations and audio instead of serving stale material against new content.
 * Translation deliberately leaves question ids, option ids, scoring, source
 * references, numbers and units untouched — a translated quiz must assess the
 * same thing as the original.
 */
import type {
  AudioAsset, LanguageCode, Notes, Outline, ProviderOrigin, Question, Quiz, TranslationRecord,
} from '@edfirst/core';
import { languages, newId, translationGlossary, uploadConfig } from '@edfirst/core';
import { badRequest, notFound } from '../middleware.js';
import { repositories } from '../repos/index.js';
import { providers } from './providers.js';

const glossaryFor = (language: LanguageCode): Record<string, string> => translationGlossary[language] ?? {};

/**
 * Collects the origin the translation provider actually reported.
 *
 * A translated document is hundreds of provider calls, but the record stores
 * one origin. It has to be the one the provider returned: reconstructing it
 * from the run mode names whichever vendor was wired in when the line was
 * written, and goes quietly wrong the moment the bundle changes.
 */
interface OriginSink { origin?: ProviderOrigin }

async function translateText(
  text: string, from: LanguageCode, to: LanguageCode, sink?: OriginSink,
): Promise<string> {
  if (!text.trim() || from === to) return text;
  const result = await providers().translation.translate({ text, from, to, glossary: glossaryFor(to) });
  if (sink) sink.origin ??= result.origin;
  return result.text;
}

/** Notes: prose is translated, structure and source references are preserved. */
export async function translateNotes(notes: Notes, to: LanguageCode, sink?: OriginSink): Promise<Notes> {
  const from = notes.language;
  return {
    ...notes,
    language: to,
    overview: await translateText(notes.overview, from, to, sink),
    objectives: await Promise.all(notes.objectives.map((o) => translateText(o, from, to, sink))),
    takeaways: await Promise.all(notes.takeaways.map((t) => translateText(t, from, to, sink))),
    revisionSummary: await translateText(notes.revisionSummary, from, to, sink),
    sections: await Promise.all(notes.sections.map(async (section) => ({
      ...section,
      heading: await translateText(section.heading, from, to, sink),
      body: await translateText(section.body, from, to, sink),
      keyConcepts: await Promise.all(section.keyConcepts.map((c) => translateText(c, from, to, sink))),
      definitions: await Promise.all(section.definitions.map(async (d) => ({
        term: await translateText(d.term, from, to, sink),
        definition: await translateText(d.definition, from, to, sink),
      }))),
      // Formulas, tables, charts and refs keep their original values: notation,
      // numbers and units must not be rewritten by a translator.
      formulas: section.formulas,
      tables: section.tables,
      charts: section.charts,
      refs: section.refs,
    }))),
  };
}

/** Quiz: ids, correct answers, rubric terms and refs are never translated. */
export async function translateQuiz(quiz: Quiz, to: LanguageCode, sink?: OriginSink): Promise<Quiz> {
  const from = quiz.language;
  const questions: Question[] = await Promise.all(quiz.questions.map(async (q) => ({
    ...q,
    text: await translateText(q.text, from, to, sink),
    topic: await translateText(q.topic, from, to, sink),
    explanation: await translateText(q.explanation, from, to, sink),
    options: q.options
      ? await Promise.all(q.options.map(async (o) => ({ optionId: o.optionId, text: await translateText(o.text, from, to, sink) })))
      : undefined,
    // The answer key and the rubric stay in the source language: grading must
    // not depend on which language the student happened to read the quiz in.
    correctOptionId: q.correctOptionId,
    rubric: q.rubric,
    sourceRef: q.sourceRef,
    questionId: q.questionId,
    generationVersion: q.generationVersion,
  })));
  return { ...quiz, language: to, questions };
}

export async function translateOutline(outline: Outline, to: LanguageCode, sink?: OriginSink): Promise<Outline> {
  const from = outline.language;
  const translateSection = async (s: Outline['sections'][number]): Promise<Outline['sections'][number]> => ({
    ...s,
    title: await translateText(s.title, from, to, sink),
    children: s.children ? await Promise.all(s.children.map(translateSection)) : undefined,
  });
  return { ...outline, language: to, sections: await Promise.all(outline.sections.map(translateSection)) };
}

export async function getOrCreateTranslation(
  kind: 'notes' | 'quiz' | 'outline', lectureId: string, to: LanguageCode,
): Promise<{ payload: unknown; cached: boolean; origin: TranslationRecord['origin'] }> {
  if (!languages.some((l) => l.code === to)) throw badRequest(`Language "${to}" is not configured.`);
  const repos = repositories();
  const lecture = await repos.getLecture(lectureId);
  if (!lecture) throw notFound('That lecture does not exist.');

  const source = kind === 'notes'
    ? await repos.latestNotes(lectureId, lecture.sourceLanguage)
    : kind === 'quiz'
      ? await repos.latestQuiz(lectureId)
      : await repos.latestOutline(lectureId);
  if (!source) throw notFound(`This lecture has no ${kind} yet.`);

  const sourceId = kind === 'notes' ? (source as Notes).noteId : kind === 'quiz' ? (source as Quiz).quizId : (source as Outline).outlineId;
  const version = source.version;

  if (to === lecture.sourceLanguage) {
    return { payload: source, cached: true, origin: { mode: providers().mode, provider: 'source' } };
  }

  // Keyed by source version, so regenerating the lecture invalidates this.
  const cached = await repos.getTranslation(kind, sourceId, version, to);
  if (cached) return { payload: cached.payload, cached: true, origin: cached.origin };

  const sink: OriginSink = {};
  const payload = kind === 'notes'
    ? await translateNotes(source as Notes, to, sink)
    : kind === 'quiz'
      ? await translateQuiz(source as Quiz, to, sink)
      : await translateOutline(source as Outline, to, sink);

  const record: TranslationRecord = {
    translationId: newId('trn'),
    sourceKind: kind,
    sourceId,
    sourceVersion: version,
    targetLanguage: to,
    payload,
    glossaryApplied: Object.keys(glossaryFor(to)),
    createdAt: new Date().toISOString(),
    // Nothing was sent to the provider when the document is already in the
    // target language or holds no prose, so there is no origin to report.
    origin: sink.origin ?? { mode: providers().mode, provider: 'no-translation-required' },
  };
  await repos.saveTranslation(record);
  return { payload, cached: false, origin: record.origin };
}

/* ----------------------------------------------------------------- audio */

/** Flattens notes into narration text, with a section offset for each heading. */
export function narrationFor(notes: Notes): { text: string; sections: { sectionId: string; text: string }[] } {
  const sections = notes.sections.map((s) => ({
    sectionId: s.sectionId,
    text: [
      `${s.heading}.`,
      s.body.replace(/^[-*]\s+/gm, '').replace(/\|.*\|/g, '').replace(/[*_#`>]/g, ' '),
      ...(s.definitions.length ? [`Definitions. ${s.definitions.map((d) => `${d.term}: ${d.definition}`).join(' ')}`] : []),
    ].join(' ').replace(/\s+/g, ' ').trim(),
  }));

  const text = [
    `${notes.overview}`,
    ...(notes.objectives.length ? [`Learning objectives. ${notes.objectives.join(' ')}`] : []),
    ...sections.map((s) => s.text),
    ...(notes.takeaways.length ? [`Key takeaways. ${notes.takeaways.join(' ')}`] : []),
  ].join('\n\n');

  return { text, sections };
}

export async function getOrCreateAudio(
  lectureId: string, language: LanguageCode, requestedVoice?: string,
): Promise<AudioAsset & { url: string }> {
  const repos = repositories();
  const p = providers();
  const lecture = await repos.getLecture(lectureId);
  if (!lecture) throw notFound('That lecture does not exist.');

  const definition = languages.find((l) => l.code === language) ?? languages[0]!;
  const voice = requestedVoice ?? definition.voice;

  const notes = language === lecture.sourceLanguage
    ? await repos.latestNotes(lectureId, lecture.sourceLanguage)
    : ((await getOrCreateTranslation('notes', lectureId, language)).payload as Notes);
  if (!notes) throw notFound('This lecture has no notes yet.');

  const cached = await repos.getAudio(notes.noteId, notes.version, language, voice);
  if (cached) {
    const url = await p.storage.createDownloadUrl(cached.key, uploadConfig.signedUrlTtlSec);
    return { ...cached, url: url.url };
  }

  const { text, sections } = narrationFor(notes);
  const spoken = await p.speech.synthesize({ text, language, voice });

  const key = `audio/${lectureId}/${notes.noteId}-v${notes.version}-${language}-${voice}.${spoken.contentType.includes('mpeg') ? 'mp3' : 'wav'}`;
  await p.storage.put(key, spoken.audio, spoken.contentType);

  // Section offsets are apportioned by narration length, which is what lets the
  // player jump between note sections.
  const totalChars = Math.max(1, sections.reduce((sum, s) => sum + s.text.length, 0));
  let offset = 0;
  const marks = sections.map((s) => {
    const startSec = Math.round((offset / totalChars) * spoken.durationSec);
    offset += s.text.length;
    return { sectionId: s.sectionId, startSec };
  });

  const asset: AudioAsset = {
    audioId: newId('aud'),
    noteId: notes.noteId,
    noteVersion: notes.version,
    language,
    voice,
    key,
    durationSec: spoken.durationSec,
    marks,
    createdAt: new Date().toISOString(),
    origin: spoken.origin,
  };
  await repos.saveAudio(asset);

  const url = await p.storage.createDownloadUrl(key, uploadConfig.signedUrlTtlSec);
  return { ...asset, url: url.url };
}
