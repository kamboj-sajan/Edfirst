/**
 * Small, dependency-free text analysis used by the demo generator.
 *
 * Everything here is extractive: it selects and rearranges material that is
 * actually present in the source. That is what makes demo output checkable —
 * every sentence in a generated note can be found in the lecture it cites.
 */

export interface Sentence { text: string; start: number; end: number }

const ABBREV = /\b(?:e\.g|i\.e|etc|vs|Dr|Mr|Mrs|Ms|Prof|Fig|approx|no)\.$/i;

export function splitSentences(text: string): Sentence[] {
  const out: Sentence[] = [];
  // A markdown heading is structure, not prose. It carries no terminating
  // punctuation, so leaving it in glues it onto the sentence that follows, and
  // the pair then surfaces verbatim in a note's overview, its takeaways and an
  // extractive tutor answer ("## Spread The range is…"). Dropping it here fixes
  // every sentence-level reader at once; word frequency still sees the heading,
  // because `contentWords` reads the original text.
  const clean = text.replace(/^[ \t]{0,3}#{1,6}[ \t]+.*$/gm, '').replace(/\s+/g, ' ').trim();
  if (!clean) return out;
  let start = 0;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch !== '.' && ch !== '!' && ch !== '?') continue;
    const candidate = clean.slice(start, i + 1).trim();
    const next = clean[i + 1];
    if (next && next !== ' ') continue;
    if (ABBREV.test(candidate)) continue;
    if (candidate.length < 2) continue;
    out.push({ text: candidate, start, end: i + 1 });
    start = i + 1;
  }
  const tail = clean.slice(start).trim();
  if (tail.length > 2) out.push({ text: tail, start, end: clean.length });
  return out;
}

const STOP = new Set([
  'the','a','an','and','or','of','to','in','is','are','was','were','be','been','being','for','on',
  'with','as','by','that','this','these','those','it','its','at','from','but','not','can','will',
  'we','you','they','he','she','their','our','your','which','when','where','how','what','why','if',
  'than','then','also','more','most','such','into','about','each','other','some','any','has','have',
  'had','do','does','did','so','no','yes','one','two','may','might','would','could','should','there',
]);

export const isStopword = (w: string): boolean => STOP.has(w.toLowerCase());

export function words(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) ?? []);
}

export function contentWords(text: string): string[] {
  return words(text).filter((w) => w.length > 2 && !STOP.has(w));
}

/** Terms ranked by frequency, with multi-word phrases preferred over parts. */
export function keyTerms(text: string, limit = 8): string[] {
  const tokens = words(text);
  const uni = new Map<string, number>();
  const bi = new Map<string, number>();

  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i]!;
    if (!STOP.has(w) && w.length > 2) uni.set(w, (uni.get(w) ?? 0) + 1);
    const nxt = tokens[i + 1];
    if (nxt && !STOP.has(w) && !STOP.has(nxt) && w.length > 2 && nxt.length > 2) {
      const phrase = `${w} ${nxt}`;
      bi.set(phrase, (bi.get(phrase) ?? 0) + 1);
    }
  }

  const phrases = [...bi.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]);
  const covered = new Set<string>();
  const out: string[] = [];
  for (const [phrase, n] of phrases) {
    if (out.length >= limit) break;
    out.push(phrase);
    for (const part of phrase.split(' ')) covered.add(part);
    void n;
  }
  for (const [term, n] of [...uni.entries()].sort((a, b) => b[1] - a[1])) {
    if (out.length >= limit) break;
    if (covered.has(term)) continue;
    if (n < 2 && out.length > limit / 2) continue;
    out.push(term);
  }
  return out;
}

/**
 * Extractive summary: sentences scored by how much of the passage's key
 * vocabulary they carry, then returned in their original order so the summary
 * still reads as prose.
 */
export function summarise(text: string, maxSentences = 3): string[] {
  const sentences = splitSentences(text);
  if (sentences.length <= maxSentences) return sentences.map((s) => s.text);

  const freq = new Map<string, number>();
  for (const w of contentWords(text)) freq.set(w, (freq.get(w) ?? 0) + 1);
  const peak = Math.max(1, ...freq.values());

  const scored = sentences.map((s, index) => {
    const ws = contentWords(s.text);
    if (!ws.length) return { index, score: 0 };
    const density = ws.reduce((sum, w) => sum + (freq.get(w) ?? 0) / peak, 0) / Math.sqrt(ws.length);
    // A lecture's opening sentence is usually its thesis.
    const positionBonus = index === 0 ? 0.35 : index < 3 ? 0.12 : 0;
    // Very short or very long sentences summarise badly.
    const lengthPenalty = ws.length < 5 ? 0.5 : ws.length > 45 ? 0.75 : 1;
    return { index, score: (density + positionBonus) * lengthPenalty };
  });

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, maxSentences)
    .sort((a, b) => a.index - b.index)
    .map((s) => sentences[s.index]!.text);
}

/** Sentences that define something, used for the notes' definition list. */
export function findDefinitions(text: string): { term: string; definition: string }[] {
  const out: { term: string; definition: string }[] = [];
  const seen = new Set<string>();
  for (const s of splitSentences(text)) {
    // "X is the …" / "X is a …" / "X is defined as …" are definitions.
    // "X is identical", "X is hard to read" are remarks about X, and are not.
    const m = s.text.match(
      /^(?:The\s+|A\s+|An\s+)?([\p{Lu}][\p{L}\s-]{2,40}?)\s+(?:is|are)\s+(?:defined as|called|known as|one of|the|a|an)\s+(.{10,240})$/u,
    ) ?? s.text.match(/^([\p{L}][\p{L}\s-]{2,40}?)\s*[:—–]\s*(.{20,240})$/u);
    if (!m) continue;
    const term = m[1]!.trim().replace(/\s+/g, ' ').replace(/^(?:The|A|An)\s+/i, '');
    const definition = m[2]!.trim();
    const key = term.toLowerCase();
    if (seen.has(key) || isStopword(key)) continue;
    // A definition names a thing in a word or three. Anything longer is a
    // sentence that merely happens to contain "is", and a short predicate is
    // usually a comment about the subject rather than a definition of it.
    if (term.split(' ').length > 3) continue;
    if (definition.length < 30) continue;
    if (/^(hard|easy|difficult|important|useful|helpful|possible|clear|obvious|better|worse|good|bad|not)\b/i.test(definition)) continue;
    seen.add(key);
    // Trim a trailing coordinated clause so the definition stays a definition.
    const trimmed = definition
      .replace(/,\s+(and|so|which|but)\s+(it\s+)?(therefore\s+)?.*$/i, '')
      .replace(/\.$/, '');
    if (trimmed.length < 25) continue;
    out.push({ term, definition: `${trimmed}.` });
    if (out.length >= 8) break;
  }
  return out;
}

/** Lines that look like mathematical statements. */
export function findFormulas(text: string): { label?: string; expression: string }[] {
  const out: { label?: string; expression: string }[] = [];
  for (const raw of text.split(/\n|(?<=\.)\s+/)) {
    const line = raw.trim();
    if (!line || line.length > 160) continue;
    const hasOperator = /[=≈≤≥±√∑×÷^]/.test(line);
    const hasDigitsOrVars = /[0-9]|\b[a-zA-Zσμ]\b/.test(line);
    if (!hasOperator || !hasDigitsOrVars) continue;
    if (/^[A-Z][a-z]+ (is|are|was) /.test(line)) continue;
    const labelled = line.match(/^(.{2,40}?)\s*[:=]\s*(.+)$/);
    out.push(labelled && /[=≈]/.test(labelled[2]!)
      ? { label: labelled[1]!.trim(), expression: labelled[2]!.trim() }
      : { expression: line });
    if (out.length >= 6) break;
  }
  return out;
}

export function findWorkedExamples(text: string): { prompt: string; solution: string }[] {
  const out: { prompt: string; solution: string }[] = [];
  const blocks = text.split(/\n{2,}/);
  for (const block of blocks) {
    if (!/^\s*(worked\s+)?example\b/i.test(block)) continue;
    const sentences = splitSentences(block);
    if (sentences.length < 2) continue;
    out.push({
      prompt: sentences[0]!.text.replace(/^\s*(worked\s+)?example\s*\d*\s*[:.]?\s*/i, ''),
      solution: sentences.slice(1).map((s) => s.text).join(' '),
    });
    if (out.length >= 4) break;
  }
  return out;
}

/**
 * Heading detection for a PDF: short standalone lines that are not sentences.
 * Numbered headings ("2.1 Measures of spread") are the strongest signal.
 */
export function detectHeadings(pageText: string): { line: string; index: number; level: 1 | 2 }[] {
  const out: { line: string; index: number; level: 1 | 2 }[] = [];
  const lines = pageText.split(/\n/);
  lines.forEach((raw, index) => {
    // A pasted-text lecture is still routed through the page-based path when it
    // has a page number, and its "## Heading" lines match none of the signals
    // below — so the marker would stay inline in the section body.
    const markdown = raw.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
    if (markdown) { out.push({ line: markdown[1]!, index, level: 1 }); return; }
    const line = raw.trim();
    if (line.length < 3 || line.length > 80) return;
    if (/[.!?;]$/.test(line)) return;
    const numbered = /^(\d+(?:\.\d+)*)\s+\S/.test(line);
    const titleish = /^[\p{Lu}]/u.test(line) && contentWords(line).length <= 9;
    const allCaps = line === line.toUpperCase() && /[\p{L}]/u.test(line) && line.length > 3;
    if (!numbered && !titleish && !allCaps) return;
    const depth = numbered ? (line.match(/^(\d+(?:\.\d+)*)/)?.[1]?.split('.').length ?? 1) : 1;
    out.push({ line: line.replace(/^\d+(?:\.\d+)*\s+/, ''), index, level: depth >= 2 ? 2 : 1 });
  });
  return out;
}

export const titleCase = (s: string): string =>
  s.replace(/\s+/g, ' ').trim().replace(/^([a-z])/, (m) => m.toUpperCase());

/** A short, human title for a passage: its first clause, trimmed. */
export function passageTitle(text: string, fallback: string): string {
  const first = splitSentences(text)[0]?.text ?? '';
  if (!first) return fallback;
  const clause = first.split(/[,;:—–]/)[0]!.trim();
  const candidate = (clause.length >= 12 && clause.length <= 70 ? clause : first).trim();
  const trimmed = candidate.length > 70 ? `${candidate.slice(0, 67).replace(/\s\S*$/, '')}…` : candidate;
  return titleCase(trimmed.replace(/\.$/, '')) || fallback;
}
