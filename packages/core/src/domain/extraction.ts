/**
 * Assembles a provider's raw output into the `ExtractionResult` the rest of
 * the pipeline consumes.
 *
 * The important step is removing table content from the flowing page text.
 * Both a hosted OCR service (line blocks) and the local pdf.js extractor report a table's
 * cells twice: once as structure and once as loose text. Left in, those rows
 * dominate keyword statistics and end up quoted as prose in the notes. The
 * table is kept — as a table.
 */
import type { ExtractionResult, ProviderOrigin, StructuredTable, TranscriptSegment, VisualAnalysis } from '../types.js';

const normalise = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Lines whose content is accounted for by a table on the same page. */
export function stripTableText(
  pages: { page: number; text: string }[],
  tables: StructuredTable[],
): { page: number; text: string }[] {
  if (!tables.length) return pages;

  const cellsByPage = new Map<number, Set<string>>();
  for (const table of tables) {
    const page = table.page ?? 0;
    const set = cellsByPage.get(page) ?? new Set<string>();
    for (const cell of table.headers) if (cell.trim()) set.add(normalise(cell));
    for (const row of table.rows) for (const cell of row) if (cell.text.trim()) set.add(normalise(cell.text));
    // Whole rows, as they appear once flattened into a line of text.
    set.add(normalise(table.headers.join(' ')));
    for (const row of table.rows) set.add(normalise(row.map((c) => c.text).join(' ')));
    cellsByPage.set(page, set);
  }

  return pages.map(({ page, text }) => {
    const cells = cellsByPage.get(page);
    if (!cells) return { page, text };
    const kept = text.split('\n').filter((line) => {
      const key = normalise(line);
      if (!key) return false;
      if (cells.has(key)) return false;
      // A line built entirely from table cells, in any order.
      const parts = key.split(' ').filter(Boolean);
      const covered = parts.filter((p) => [...cells].some((c) => c.split(' ').includes(p))).length;
      return !(parts.length >= 3 && covered === parts.length && /\d/.test(key));
    });
    return { page, text: kept.join('\n') };
  });
}

export interface AssembleInput {
  lectureId: string;
  processingVersion: number;
  pages?: { page: number; text: string }[];
  transcript?: TranscriptSegment[];
  tables?: StructuredTable[];
  visuals?: VisualAnalysis[];
  pageCount?: number;
  durationSec?: number;
  origin: ProviderOrigin;
}

export function assembleExtraction(input: AssembleInput): ExtractionResult {
  const tables = input.tables ?? [];
  const pages = stripTableText(input.pages ?? [], tables);

  return {
    lectureId: input.lectureId,
    processingVersion: input.processingVersion,
    text: pages.map((p) => ({ page: p.page, text: p.text })),
    transcript: input.transcript,
    tables,
    visuals: input.visuals ?? [],
    pageCount: input.pageCount,
    durationSec: input.durationSec,
    origin: input.origin,
  };
}
