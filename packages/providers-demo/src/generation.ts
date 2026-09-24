/**
 * The demo generator.
 *
 * It produces outlines, notes, quizzes and tutor answers *from the lecture's
 * own extracted content* — no language model, no network, identical output on
 * every machine. Because it is extractive, everything it emits can be checked
 * against the source it cites, which is what makes the demo worth showing.
 *
 * It is never presented as a live model: every result carries
 * `{ mode: 'demo' }` and the interface labels it as simulated.
 */
import type {
  ExtractionResult, GenerationProvider, LanguageCode, NoteSection, OutlineSection,
  ProviderOrigin, Question, QuestionOption, SourceRef, StructuredTable, VisualAnalysis,
} from '@edfirst/core';
import { newId } from '@edfirst/core';
import {
  contentWords, detectHeadings, findDefinitions, findFormulas, findWorkedExamples,
  keyTerms, passageTitle, splitSentences, summarise, titleCase, words,
} from './textkit.js';

const origin: ProviderOrigin = { mode: 'demo', provider: 'demo-extractive', model: 'edfirst-demo-generator-v1' };

/* ------------------------------------------------------------- outline */

interface Passage {
  title: string;
  text: string;
  page?: number;
  pageEnd?: number;
  timeStartSec?: number;
  timeEndSec?: number;
}

/** Groups a PDF's pages into sections using detected headings. */
function pdfPassages(extraction: ExtractionResult): Passage[] {
  const byPage = new Map<number, string>();
  for (const block of extraction.text) {
    if (block.page === undefined) continue;
    byPage.set(block.page, `${byPage.get(block.page) ?? ''}\n${block.text}`);
  }
  const pages = [...byPage.entries()].sort((a, b) => a[0] - b[0]);
  if (!pages.length) return [];

  const passages: Passage[] = [];
  let current: Passage | undefined;

  for (const [page, text] of pages) {
    const lines = text.split('\n');
    const headings = detectHeadings(text).filter((h) => h.level === 1);
    if (!headings.length) {
      if (current) { current.text += `\n${text}`; current.pageEnd = page; }
      else current = { title: passageTitle(text, `Page ${page}`), text, page, pageEnd: page };
      continue;
    }
    // A new section starts at each heading on the page, so the outline mirrors
    // the document's own structure rather than its pagination.
    headings.forEach((heading, i) => {
      const from = heading.index;
      const to = headings[i + 1]?.index ?? lines.length;
      const body = lines.slice(from + 1, to).join('\n').trim();
      if (i === 0 && from > 0 && current) {
        current.text += `\n${lines.slice(0, from).join('\n')}`;
        current.pageEnd = page;
      }
      if (current) passages.push(current);
      current = { title: titleCase(heading.line), text: body, page, pageEnd: page };
    });
  }
  if (current) passages.push(current);

  // A heading with almost nothing under it belongs to its neighbour.
  const merged: Passage[] = [];
  for (const p of passages) {
    const previous = merged[merged.length - 1];
    if (previous && p.text.length < 220) {
      previous.text += `\n\n${p.title}\n${p.text}`;
      previous.pageEnd = p.pageEnd ?? previous.pageEnd;
    } else {
      merged.push(p);
    }
  }
  return merged;
}

/** Groups a transcript into sections on pauses and length. */
function transcriptPassages(extraction: ExtractionResult, targetSec?: number): Passage[] {
  const segments = extraction.transcript ?? [];
  if (!segments.length) return [];
  // Aim for roughly six sections regardless of length, within sane bounds, so
  // a 90-second lecture is not summarised as a single undivided block.
  const duration = segments[segments.length - 1]!.endSec - segments[0]!.startSec;
  const target = targetSec ?? Math.min(180, Math.max(15, Math.round(duration / 6)));
  const passages: Passage[] = [];
  let buffer: typeof segments = [];

  const flush = () => {
    if (!buffer.length) return;
    const text = buffer.map((s) => s.text).join(' ');
    passages.push({
      title: passageTitle(text, `From ${Math.round(buffer[0]!.startSec)}s`),
      text,
      timeStartSec: buffer[0]!.startSec,
      timeEndSec: buffer[buffer.length - 1]!.endSec,
    });
    buffer = [];
  };

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    buffer.push(seg);
    const spanned = seg.endSec - (buffer[0]?.startSec ?? seg.startSec);
    if (spanned >= target) flush();
  }
  flush();
  return passages;
}

/**
 * Splits a written lesson.
 *
 * Markdown headings are structure, not prose: a heading line carries no
 * terminating punctuation, so leaving it in the body glues it onto the
 * following sentence and hides that sentence from sentence-level analysis.
 * Headings therefore become titles and are removed from the body.
 */
function plainPassages(extraction: ExtractionResult): Passage[] {
  const joined = extraction.text.map((t) => t.text).join('\n\n');
  const lines = joined.split('\n');
  const headingAt = (line: string): string | undefined => {
    const md = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    return md ? md[2] : undefined;
  };

  const passages: Passage[] = [];
  if (lines.some((l) => headingAt(l) !== undefined)) {
    let title: string | undefined;
    let buffer: string[] = [];
    const flush = () => {
      const text = buffer.join('\n').trim();
      if (!text && !title) return;
      passages.push({ title: title ?? passageTitle(text, `Section ${passages.length + 1}`), text });
      buffer = [];
    };
    for (const line of lines) {
      const heading = headingAt(line);
      if (heading === undefined) { buffer.push(line); continue; }
      flush();
      title = titleCase(heading);
    }
    flush();
  } else {
    let buffer: string[] = [];
    for (const block of joined.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean)) {
      buffer.push(block);
      if (buffer.join(' ').length > 700) {
        const text = buffer.join('\n\n');
        passages.push({ title: passageTitle(text, `Section ${passages.length + 1}`), text });
        buffer = [];
      }
    }
    if (buffer.length) {
      const text = buffer.join('\n\n');
      passages.push({ title: passageTitle(text, `Section ${passages.length + 1}`), text });
    }
  }

  // A heading with almost nothing under it belongs with its neighbour.
  const merged: Passage[] = [];
  for (const passage of passages) {
    const previous = merged[merged.length - 1];
    if (previous && passage.text.length < 160) {
      previous.text += `\n\n${passage.title}\n${passage.text}`;
    } else {
      merged.push(passage);
    }
  }
  return merged;
}

export function derivePassages(extraction: ExtractionResult, sourceType: 'pdf' | 'video' | 'text'): Passage[] {
  const passages = sourceType === 'video'
    ? transcriptPassages(extraction)
    : sourceType === 'pdf'
      ? pdfPassages(extraction)
      : plainPassages(extraction);
  return passages.length ? passages : plainPassages(extraction);
}

function passageRef(p: Passage, lectureId: string): SourceRef {
  return p.page !== undefined
    ? { lectureId, type: 'page', page: p.page }
    : { lectureId, type: 'timestamp', timeSec: Math.round(p.timeStartSec ?? 0) };
}

const inPassage = (p: Passage, page?: number, timeSec?: number): boolean => {
  if (page !== undefined && p.page !== undefined) return page >= p.page && page <= (p.pageEnd ?? p.page);
  if (timeSec !== undefined && p.timeStartSec !== undefined) return timeSec >= p.timeStartSec && timeSec <= (p.timeEndSec ?? p.timeStartSec);
  return false;
};

/* --------------------------------------------------------------- quiz */

const numeric = (s: string): number | undefined => {
  const m = s.replace(/[, ]/g, '').match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : undefined;
};

/** Column indexes whose cells parse as numbers in most rows. */
function numericColumns(table: StructuredTable): number[] {
  const out: number[] = [];
  for (let c = 0; c < table.headers.length; c++) {
    let hits = 0;
    for (const row of table.rows) if (numeric(row[c]?.text ?? '') !== undefined) hits += 1;
    if (table.rows.length && hits / table.rows.length >= 0.7) out.push(c);
  }
  return out;
}

function tableQuestions(table: StructuredTable, lectureId: string, topic: string): Question[] {
  const cols = numericColumns(table);
  if (!table.rows.length || !cols.length) return [];
  const labelCol = table.headers.findIndex((_, i) => !cols.includes(i));
  if (labelCol < 0) return [];

  const ref: SourceRef = table.page !== undefined
    ? { lectureId, type: 'page', page: table.page }
    : { lectureId, type: 'timestamp', timeSec: Math.round(table.timeSec ?? 0) };

  const out: Question[] = [];
  // Prefer a column that measures something over one that merely counts rows:
  // "which cohort scored highest" is a question worth asking, "which cohort has
  // the most learners" usually is not.
  const isCount = (h: string) => /^(n|count|learners|students|people|participants|number)\b/i.test(h.trim());
  const col = cols.find((c) => !isCount(table.headers[c] ?? '')) ?? cols[0]!;
  const header = table.headers[col]!;
  const labels = table.rows.map((r) => r[labelCol]?.text?.trim() ?? '');
  const values = table.rows.map((r) => numeric(r[col]?.text ?? ''));

  // The correct answer is computed from the table itself, so it is verifiable.
  let bestIdx = -1;
  values.forEach((v, i) => { if (v !== undefined && (bestIdx < 0 || v > (values[bestIdx] ?? -Infinity))) bestIdx = i; });
  if (bestIdx >= 0 && labels[bestIdx] && new Set(labels).size >= 3) {
    const distractors = labels.filter((_, i) => i !== bestIdx).slice(0, 3);
    const options: QuestionOption[] = [labels[bestIdx]!, ...distractors]
      .map((text, i) => ({ optionId: String.fromCharCode(97 + i), text }));
    out.push({
      questionId: newId('q'),
      type: 'mcq',
      topic,
      difficulty: 'easy',
      text: table.caption
        ? `In the table “${table.caption}”, which ${table.headers[labelCol]?.toLowerCase() ?? 'row'} has the highest value in the “${header}” column?`
        : `In the table on ${table.page !== undefined ? `page ${table.page}` : 'this lecture'}, which ${table.headers[labelCol]?.toLowerCase() ?? 'row'} has the highest value in the “${header}” column?`,
      options,
      correctOptionId: 'a',
      explanation: `${labels[bestIdx]} records ${table.rows[bestIdx]?.[col]?.text} under “${header}”, the largest value in that column.`,
      sourceRef: ref,
      generationVersion: 1,
    });
  }

  let worstIdx = -1;
  values.forEach((v, i) => { if (v !== undefined && (worstIdx < 0 || v < (values[worstIdx] ?? Infinity))) worstIdx = i; });
  if (worstIdx >= 0 && worstIdx !== bestIdx && labels[worstIdx] && new Set(labels).size >= 3) {
    const distractors = labels.filter((_, i) => i !== worstIdx).slice(0, 3);
    const options: QuestionOption[] = [labels[worstIdx]!, ...distractors]
      .map((text, i) => ({ optionId: String.fromCharCode(97 + i), text }));
    out.push({
      questionId: newId('q'),
      type: 'mcq',
      topic,
      difficulty: 'medium',
      text: `Still reading that table, which ${table.headers[labelCol]?.toLowerCase() ?? 'row'} has the lowest value in the “${header}” column?`,
      options,
      correctOptionId: 'a',
      explanation: `${labels[worstIdx]} records ${table.rows[worstIdx]?.[col]?.text}, the smallest value in the “${header}” column.`,
      sourceRef: ref,
      generationVersion: 1,
    });
  }
  return out;
}

function chartQuestions(v: VisualAnalysis, lectureId: string, topic: string): Question[] {
  const readable = (v.values ?? []).filter((x) => !x.uncertain && x.value !== undefined);
  if (readable.length < 3) return [];
  const ref: SourceRef = v.page !== undefined
    ? { lectureId, type: 'page', page: v.page }
    : { lectureId, type: 'timestamp', timeSec: Math.round(v.timeSec ?? 0) };

  const sorted = [...readable].sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
  const top = sorted[0]!;
  const options: QuestionOption[] = [top.label, ...sorted.slice(1, 4).map((x) => x.label)]
    .map((text, i) => ({ optionId: String.fromCharCode(97 + i), text }));
  if (new Set(options.map((o) => o.text)).size !== options.length) return [];

  return [{
    questionId: newId('q'),
    type: 'mcq',
    topic,
    difficulty: 'easy',
    text: `In the chart “${v.title ?? 'shown in this lecture'}”, which category has the highest ${v.axes?.y ?? 'value'}?`,
    options,
    correctOptionId: 'a',
    explanation: `${top.label} is highest at ${top.value}${v.units ? ` ${v.units}` : ''}, as read from the chart.`,
    sourceRef: ref,
    generationVersion: 1,
  }];
}

function definitionQuestions(
  definitions: { term: string; definition: string }[], lectureId: string, ref: SourceRef, topic: string,
): Question[] {
  if (definitions.length < 3) return [];
  const out: Question[] = [];
  for (let i = 0; i < Math.min(2, definitions.length); i++) {
    const target = definitions[i]!;
    const others = definitions.filter((_, j) => j !== i).slice(0, 3);
    if (others.length < 2) break;
    const options: QuestionOption[] = [target.definition, ...others.map((d) => d.definition)]
      .map((text, k) => ({ optionId: String.fromCharCode(97 + k), text: text.length > 160 ? `${text.slice(0, 157)}…` : text }));
    if (new Set(options.map((o) => o.text.toLowerCase())).size !== options.length) continue;
    out.push({
      questionId: newId('q'),
      type: 'mcq',
      topic,
      difficulty: 'medium',
      text: `According to this lecture, which statement best describes ${target.term.toLowerCase()}?`,
      options,
      correctOptionId: 'a',
      explanation: `The lecture defines ${target.term.toLowerCase()} as: ${target.definition}`,
      sourceRef: ref,
      generationVersion: 1,
    });
    void lectureId;
  }
  return out;
}

function shortAnswerQuestion(passage: Passage, lectureId: string, topic: string): Question | undefined {
  const terms = keyTerms(passage.text, 4).filter((t) => t.length > 3);
  if (terms.length < 2) return undefined;
  const summary = summarise(passage.text, 1)[0] ?? '';
  if (summary.length < 40) return undefined;
  return {
    questionId: newId('q'),
    type: 'short',
    topic,
    difficulty: 'medium',
    text: `In your own words, explain what this lecture says about ${topic.toLowerCase()}. Cover the ideas it emphasises.`,
    rubric: { mustInclude: terms.slice(0, 3), maxScore: 3 },
    explanation: `A complete answer touches on ${terms.slice(0, 3).join(', ')}. The lecture puts it this way: ${summary}`,
    sourceRef: passageRef(passage, lectureId),
    generationVersion: 1,
  };
}

/* ------------------------------------------------------- tutor answering */

type Evidence = Parameters<GenerationProvider['answer']>[0]['evidence'][number];

const SUPERLATIVE_HIGH = /\b(highest|largest|greatest|most|maximum|top|biggest|peak)\b/i;
const SUPERLATIVE_LOW = /\b(lowest|smallest|least|minimum|fewest)\b/i;

/** Re-parses a markdown table chunk back into rows so a question about it can
 *  be answered from the data rather than from prose about the data. */
function parseTableChunk(content: string): { caption?: string; headers: string[]; rows: string[][] } | undefined {
  const lines = content.split('\n').map((l) => l.trim()).filter(Boolean);
  const headerIdx = lines.findIndex((l) => l.startsWith('|'));
  if (headerIdx < 0 || !lines[headerIdx + 1]?.includes('---')) return undefined;
  const cells = (line: string) => line.split('|').slice(1, -1).map((c) => c.trim());
  const headers = cells(lines[headerIdx]!);
  const rows = lines.slice(headerIdx + 2).filter((l) => l.startsWith('|')).map(cells);
  const captionLine = lines[0]!.startsWith('Table') ? lines[0]! : undefined;
  return { caption: captionLine?.replace(/^Table:?\s*/, ''), headers, rows };
}

/** Parses the `- label: value` block a chart chunk carries. */
function parseChartValues(content: string): { label: string; value?: number; uncertain: boolean }[] {
  const out: { label: string; value?: number; uncertain: boolean }[] = [];
  for (const line of content.split('\n')) {
    const m = line.match(/^-\s*(.+?):\s*(.*)$/);
    if (!m) continue;
    const uncertain = /not clearly readable/i.test(m[2] ?? '');
    out.push({ label: m[1]!.trim(), value: numeric(m[2] ?? ''), uncertain });
  }
  return out;
}

/** Words in the question that could name a measure, ignoring the superlative
 *  itself and the generic vocabulary of asking. */
function measureWords(question: string): Set<string> {
  const ignore = new Set([
    'highest', 'largest', 'greatest', 'most', 'maximum', 'top', 'biggest', 'peak',
    'lowest', 'smallest', 'least', 'minimum', 'fewest', 'row', 'rows', 'column',
    'table', 'chart', 'figure', 'graph', 'which', 'what', 'has', 'have', 'value', 'values',
  ]);
  return new Set(contentWords(question).filter((w) => !ignore.has(w)));
}

function answerFromStructured(question: string, evidence: Evidence[]):
  { answer: string; citedChunkIds: string[] } | undefined {
  const wantsHigh = SUPERLATIVE_HIGH.test(question);
  const wantsLow = SUPERLATIVE_LOW.test(question);
  if (!wantsHigh && !wantsLow) return undefined;

  const qWords = new Set(contentWords(question));
  const measures = measureWords(question);

  for (const ev of evidence) {
    if (ev.sourceType === 'table') {
      const table = parseTableChunk(ev.content);
      if (!table || !table.rows.length) continue;
      const numericCols = table.headers
        .map((_, i) => i)
        .filter((i) => table.rows.filter((r) => numeric(r[i] ?? '') !== undefined).length / table.rows.length >= 0.7);
      if (!numericCols.length) continue;

      // The question must be answerable *from this column*. Picking an
      // arbitrary numeric column when the question named a different measure
      // would produce a confident wrong answer, which is the worst outcome.
      let col = numericCols.find((i) => contentWords(table.headers[i] ?? '').some((w) => qWords.has(w))) ?? -1;
      if (col < 0) {
        const anyHeaderMatch = table.headers.some((h) => contentWords(h).some((w) => measures.has(w)));
        if (measures.size > 0 && !anyHeaderMatch) continue; // asks about something this table lacks
        col = numericCols[0]!;
      }
      const labelCol = table.headers.findIndex((_, i) => !numericCols.includes(i));
      if (labelCol < 0) continue;

      let bestIdx = -1;
      table.rows.forEach((r, i) => {
        const v = numeric(r[col] ?? '');
        if (v === undefined) return;
        const bv = bestIdx >= 0 ? numeric(table.rows[bestIdx]![col] ?? '') ?? 0 : undefined;
        if (bestIdx < 0 || (wantsHigh ? v > (bv ?? -Infinity) : v < (bv ?? Infinity))) bestIdx = i;
      });
      if (bestIdx < 0) continue;

      const label = table.rows[bestIdx]![labelCol];
      const value = table.rows[bestIdx]![col];
      const header = table.headers[col];
      return {
        answer: [
          `**${label}** has the ${wantsHigh ? 'highest' : 'lowest'} ${header?.toLowerCase()}, at **${value}**.`,
          '',
          `Reading the whole column from the table${table.caption ? ` “${table.caption}”` : ''}:`,
          '',
          `| ${table.headers[labelCol]} | ${header} |`,
          `| --- | --- |`,
          ...table.rows.map((r) => `| ${r[labelCol]} | ${r[col]} |`),
        ].join('\n'),
        citedChunkIds: [ev.chunkId],
      };
    }

    if (ev.sourceType === 'chart') {
      const values = parseChartValues(ev.content).filter((v) => v.value !== undefined && !v.uncertain);
      if (values.length < 2) continue;
      // Only answer from a chart whose measured axis is what was asked about.
      // Match against the measured (y) axis only. The chart's title usually
      // names the *categories* too, and matching on those would let a question
      // about one measure be answered with the numbers for another.
      const axisLine = ev.content.split('\n').find((l) => l.startsWith('Axes:')) ?? '';
      const axisY = axisLine.split(';').find((part) => /y\s*=/.test(part)) ?? '';
      const axisTerms = new Set(contentWords(axisY.replace(/^.*y\s*=/, '')));
      if (measures.size > 0 && ![...measures].some((w) => axisTerms.has(w))) continue;
      const sorted = [...values].sort((a, b) => (wantsHigh ? (b.value ?? 0) - (a.value ?? 0) : (a.value ?? 0) - (b.value ?? 0)));
      const best = sorted[0]!;
      const unreadable = parseChartValues(ev.content).filter((v) => v.uncertain);
      return {
        answer: [
          `**${best.label}** is ${wantsHigh ? 'highest' : 'lowest'}, at **${best.value}**.`,
          '',
          'Values read from the chart:',
          ...sorted.map((v) => `- ${v.label}: ${v.value}`),
          ...(unreadable.length
            ? ['', `Not every label on this chart is legible — ${unreadable.map((v) => v.label).join(', ')} could not be read reliably, so they are excluded rather than guessed at.`]
            : []),
        ].join('\n'),
        citedChunkIds: [ev.chunkId],
      };
    }
  }
  return undefined;
}

/** Words that carry no subject matter — they describe the asking, not the topic. */
const GENERIC_ASKING = new Set([
  'explain', 'concept', 'simply', 'simpler', 'tell', 'describe', 'show', 'shows',
  'mean', 'means', 'meaning', 'understand', 'help', 'again', 'more', 'about',
  'question', 'answer', 'incorrect', 'wrong', 'right', 'difference', 'between',
  'summarise', 'summarize', 'summary', 'lecture', 'section', 'material', 'this',
]);

/**
 * Does the material plausibly cover what was asked?
 *
 * Without this, one incidental word in common ("the boiling *point* of
 * mercury" against "a single extreme *point*") is enough to produce a
 * confident-looking answer about something the lecture never mentions. A
 * question whose subject terms are mostly absent from the evidence is treated
 * as unanswerable, which is the honest outcome.
 *
 * A question made only of generic asking words ("explain this more simply")
 * has no subject terms to check, and is allowed through: it is a follow-up
 * about whatever is already on screen.
 */
function evidenceCoversQuestion(question: string, evidence: Evidence[]): boolean {
  const terms = [...new Set(contentWords(question))].filter((w) => !GENERIC_ASKING.has(w) && w.length > 2);
  if (!terms.length) return true;
  const haystack = evidence.map((e) => e.content.toLowerCase()).join(' ');
  const present = terms.filter((t) => haystack.includes(t)).length;
  return present / terms.length >= 0.5;
}

function extractiveAnswer(question: string, evidence: Evidence[]):
  { answer: string; citedChunkIds: string[] } {
  const qWords = new Set(contentWords(question));
  const scored: { sentence: string; chunkId: string; score: number }[] = [];

  for (const ev of evidence.slice(0, 5)) {
    for (const s of splitSentences(ev.content)) {
      if (s.text.startsWith('|')) continue;
      const ws = contentWords(s.text);
      if (ws.length < 4) continue;
      const overlap = ws.filter((w) => qWords.has(w)).length;
      const score = overlap / Math.sqrt(ws.length);
      if (score > 0) scored.push({ sentence: s.text, chunkId: ev.chunkId, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const picked = scored.slice(0, 4);

  // Nothing in the retrieved material addresses the question. Returning the
  // nearest passage anyway would look like an answer, so return nothing and
  // let the caller report insufficient evidence.
  if (!picked.length) return { answer: '', citedChunkIds: [] };

  const cited = [...new Set(picked.map((p) => p.chunkId))];
  const body = picked.map((p) => `- ${p.sentence}`).join('\n');
  return {
    answer: `From your lecture material:\n\n${body}`,
    citedChunkIds: cited,
  };
}

/* ------------------------------------------------------------- provider */

export function createDemoGenerationProvider(): GenerationProvider {
  return {
    async generateOutline({ lectureId, title, sourceType, extraction, language }) {
      const passages = derivePassages(extraction, sourceType);
      const sections: OutlineSection[] = passages.map((p, i) => {
        const children: OutlineSection[] = [];
        // A long passage gets subsections so the outline stays navigable.
        if (p.text.length > 1600) {
          const terms = keyTerms(p.text, 2);
          terms.forEach((t, j) => children.push({
            sectionId: `${lectureId}-s${i}-c${j}`,
            title: titleCase(t),
            level: 2,
            page: p.page,
            timeStartSec: p.timeStartSec,
          }));
        }
        return {
          sectionId: `${lectureId}-s${i}`,
          title: p.title,
          level: 1,
          page: p.page,
          pageEnd: p.pageEnd,
          timeStartSec: p.timeStartSec !== undefined ? Math.round(p.timeStartSec) : undefined,
          timeEndSec: p.timeEndSec !== undefined ? Math.round(p.timeEndSec) : undefined,
          children: children.length ? children : undefined,
        };
      });

      void title;
      return {
        lectureId,
        language,
        sections,
        generatedAt: new Date().toISOString(),
        origin,
      };
    },

    async generateNotes({ lectureId, title, outline, extraction, language }) {
      const sourceType = extraction.transcript?.length ? 'video' : extraction.pageCount ? 'pdf' : 'text';
      const passages = derivePassages(extraction, sourceType);
      const whole = extraction.text.map((t) => t.text).join('\n\n') +
        (extraction.transcript?.map((s) => s.text).join(' ') ?? '');

      const sections: NoteSection[] = passages.map((p, i) => {
        const outlineSection = outline.sections[i];
        const bullets = summarise(p.text, 4);
        const definitions = findDefinitions(p.text);
        const formulas = findFormulas(p.text);
        const examples = findWorkedExamples(p.text);
        const tables = extraction.tables.filter((t) => inPassage(p, t.page, t.timeSec));
        const charts = extraction.visuals.filter((v) => inPassage(p, v.page, v.timeSec));

        const body = [
          ...bullets.map((b) => `- ${b}`),
          ...(tables.length ? ['', ...tables.map((t) => `**${t.caption ?? 'Table'}** — ${t.rows.length} rows across ${t.headers.length} columns: ${t.headers.join(', ')}.`)] : []),
          ...(charts.length ? ['', ...charts.map((c) => `**${c.title ?? 'Figure'}** — ${c.description}`)] : []),
        ].join('\n');

        return {
          sectionId: outlineSection?.sectionId ?? `${lectureId}-s${i}`,
          outlineSectionId: outlineSection?.sectionId,
          heading: p.title,
          body,
          keyConcepts: keyTerms(p.text, 5).map(titleCase),
          definitions,
          formulas,
          workedExamples: examples,
          tables,
          charts,
          refs: [passageRef(p, lectureId)],
        };
      });

      const overviewSentences = summarise(whole, 3);
      const topTerms = keyTerms(whole, 5);

      return {
        lectureId,
        language,
        overview: overviewSentences.join(' ') || `Generated notes for ${title}.`,
        objectives: topTerms.slice(0, 4).map((t) => `Explain ${t} as presented in this lecture.`),
        sections,
        takeaways: summarise(whole, 4),
        revisionSummary: [
          `**${title}** in one pass:`,
          ...sections.slice(0, 5).map((s) => `- ${s.heading}: ${s.keyConcepts.slice(0, 3).join(', ') || 'see notes'}`),
        ].join('\n'),
        origin,
      };
    },

    async generateQuiz({ lectureId, title, outline, notes, extraction, count = 8 }) {
      const questions: Question[] = [];
      const topicFor = (page?: number, timeSec?: number): string => {
        const section = outline.sections.find((s) =>
          (page !== undefined && s.page !== undefined && page >= s.page && page <= (s.pageEnd ?? s.page)) ||
          (timeSec !== undefined && s.timeStartSec !== undefined && timeSec >= s.timeStartSec && timeSec <= (s.timeEndSec ?? s.timeStartSec)));
        return section?.title ?? outline.sections[0]?.title ?? title;
      };

      // Structured evidence first: these questions have computable answers.
      for (const table of extraction.tables) {
        questions.push(...tableQuestions(table, lectureId, topicFor(table.page, table.timeSec)));
      }
      for (const visual of extraction.visuals) {
        questions.push(...chartQuestions(visual, lectureId, topicFor(visual.page, visual.timeSec)));
      }

      const allDefinitions = notes.sections.flatMap((s) => s.definitions);
      const firstRef = notes.sections[0]?.refs[0] ?? { lectureId, type: 'page' as const, page: 1 };
      questions.push(...definitionQuestions(allDefinitions, lectureId, firstRef, topicFor(firstRef.page, firstRef.timeSec)));

      const sourceType = extraction.transcript?.length ? 'video' : extraction.pageCount ? 'pdf' : 'text';
      for (const passage of derivePassages(extraction, sourceType)) {
        if (questions.length >= count) break;
        const q = shortAnswerQuestion(passage, lectureId, passage.title);
        if (q) questions.push(q);
      }

      return { questions: questions.slice(0, count), origin };
    },

    async answer({ question, evidence, language }) {
      if (!evidence.length) {
        return {
          answer: insufficientMessage(language),
          citedChunkIds: [],
          insufficientEvidence: true,
          origin,
        };
      }

      const structured = answerFromStructured(question, evidence);
      if (structured) {
        return { ...structured, insufficientEvidence: false, origin };
      }

      if (!evidenceCoversQuestion(question, evidence)) {
        return { answer: insufficientMessage(language), citedChunkIds: [], insufficientEvidence: true, origin };
      }

      const extracted = extractiveAnswer(question, evidence);
      if (!extracted.citedChunkIds.length || !extracted.answer) {
        return { answer: insufficientMessage(language), citedChunkIds: [], insufficientEvidence: true, origin };
      }
      return { ...extracted, insufficientEvidence: false, origin };
    },

    /**
     * The same answer, but the evidence is searched for rather than supplied.
     *
     * This is a real loop, not a stand-in for one: it answers from the seed
     * when the seed is enough, and otherwise re-searches on terms drawn from
     * the question that the evidence does not already cover, merging what comes
     * back before trying again. It is deterministic, which is what makes it
     * testable — and it terminates on its own as well as on the guard's budget,
     * because it stops as soon as a refinement adds nothing new.
     */
    async answerWithTools({ question, history, seed, language }, toolkit) {
      let evidence: Evidence[] = [...seed];
      const seen = new Set(evidence.map((e) => e.chunkId));

      for (;;) {
        const attempt = await this.answer({ question, history, evidence, language });
        if (!attempt.insufficientEvidence) return attempt;

        // Terms the question asks about that nothing retrieved so far mentions.
        const haystack = evidence.map((e) => e.content.toLowerCase()).join(' ');
        const missing = keyTerms(question, 4).filter((t) => t.length > 3 && !haystack.includes(t));
        if (!missing.length) return attempt;

        const { evidence: found } = await toolkit.search({ query: missing.join(' ') });
        const fresh = found.filter((e) => !seen.has(e.chunkId));
        // No new evidence means another pass would reach the same conclusion.
        if (!fresh.length) return attempt;

        for (const e of fresh) seen.add(e.chunkId);
        evidence = [...evidence, ...fresh];
      }
    },

    async summariseConfusion({ questions, lectureTitle, evidence }) {
      const joined = questions.join(' ');
      const terms = keyTerms(joined, 3);
      const focus = terms[0] ? titleCase(terms[0]) : 'this section';
      const support = evidence.length ? summarise(evidence.join(' '), 2).join(' ') : '';
      return {
        summary: `Repeated questions about ${focus} in “${lectureTitle}”.`,
        proposedClarification: support
          ? `${focus}: ${support}`
          : `${focus} is being asked about repeatedly — a short worked example here would help.`,
        origin,
      };
    },
  };
}

function insufficientMessage(language: LanguageCode): string {
  if (language === 'hi') {
    return 'आपकी अपलोड की गई सामग्री में इस प्रश्न का उत्तर देने के लिए पर्याप्त जानकारी नहीं है। मैं केवल आपके पाठ्य सामग्री से ही उत्तर दे सकता हूँ।';
  }
  return [
    'Your material does not contain enough information to answer that.',
    '',
    'I only answer from the lectures you have uploaded or been given access to, so I would rather say this than guess. Try rephrasing, or upload the lecture that covers it.',
  ].join('\n');
}

export const demoGenerationOrigin = origin;
export { words };
