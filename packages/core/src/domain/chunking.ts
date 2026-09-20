/**
 * Turns an extraction result into retrievable chunks.
 *
 * Tables and visuals become first-class chunks with their structure preserved,
 * rather than being flattened into prose — that is what lets the tutor answer
 * "which row has the highest value" from the actual numbers.
 */
import { retrievalConfig } from '../config.js';
import type {
  Chunk, ChunkSourceType, ExtractionResult, StructuredTable, VisualAnalysis,
} from '../types.js';
import { newId } from '../util/ids.js';

export function tableToText(t: StructuredTable): string {
  const header = `| ${t.headers.join(' | ')} |`;
  const divider = `| ${t.headers.map(() => '---').join(' | ')} |`;
  const rows = t.rows.map((r) => `| ${r.map((c) => c.text).join(' | ')} |`);
  return [t.caption ? `Table: ${t.caption}` : 'Table', header, divider, ...rows].join('\n');
}

export function visualToText(v: VisualAnalysis): string {
  const lines: string[] = [];
  lines.push(`${v.kind === 'chart' ? 'Chart' : v.kind === 'diagram' ? 'Diagram' : 'Visual'}: ${v.title ?? 'untitled'}`);
  if (v.axes?.x || v.axes?.y) lines.push(`Axes: x = ${v.axes?.x ?? 'unlabelled'}; y = ${v.axes?.y ?? 'unlabelled'}`);
  if (v.units) lines.push(`Units: ${v.units}`);
  if (v.legend?.length) lines.push(`Legend: ${v.legend.join(', ')}`);
  if (v.values?.length) {
    lines.push('Values:');
    for (const val of v.values) {
      const shown = val.value !== undefined ? String(val.value) : (val.text ?? '');
      lines.push(`- ${val.label}: ${shown}${val.uncertain ? ' (value not clearly readable)' : ''}`);
    }
  }
  if (v.trends?.length) lines.push(`Trends: ${v.trends.join('; ')}`);
  lines.push(v.description);
  if (v.uncertain) lines.push('Some values in this visual could not be read reliably.');
  return lines.join('\n');
}

function splitText(text: string, size: number, overlap: number): string[] {
  const clean = text.replace(/\s+\n/g, '\n').trim();
  if (clean.length <= size) return clean ? [clean] : [];
  const out: string[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(clean.length, start + size);
    if (end < clean.length) {
      // Prefer a sentence or paragraph boundary near the end of the window.
      const window = clean.slice(start, end);
      const boundary = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('. '), window.lastIndexOf('? '));
      if (boundary > size * 0.5) end = start + boundary + 1;
    }
    const piece = clean.slice(start, end).trim();
    if (piece) out.push(piece);
    if (end >= clean.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return out;
}

export interface ChunkContext {
  courseId: string;
  lectureId: string;
  accessScope: string;
  embeddingVersion: string;
  processingVersion: number;
}

export function buildChunks(extraction: ExtractionResult, ctx: ChunkContext): Omit<Chunk, 'embedding'>[] {
  const out: Omit<Chunk, 'embedding'>[] = [];
  const base = {
    courseId: ctx.courseId,
    lectureId: ctx.lectureId,
    accessScope: ctx.accessScope,
    embeddingVersion: ctx.embeddingVersion,
    processingVersion: ctx.processingVersion,
  };
  const add = (
    sourceType: ChunkSourceType,
    content: string,
    extra: Partial<Omit<Chunk, 'embedding'>> = {},
  ) => {
    if (!content.trim()) return;
    out.push({ chunkId: newId('chk'), ...base, sourceType, content, ...extra });
  };

  for (const block of extraction.text) {
    for (const piece of splitText(block.text, retrievalConfig.chunkChars, retrievalConfig.chunkOverlapChars)) {
      add('text', piece, { page: block.page, timeStartSec: block.timeStartSec, timeEndSec: block.timeEndSec });
    }
  }

  if (extraction.transcript?.length) {
    // Group transcript segments into passages that are long enough to carry
    // meaning while keeping an exact timestamp range for citation.
    let buffer: typeof extraction.transcript = [];
    let chars = 0;
    const flush = () => {
      if (!buffer.length) return;
      add('transcript', buffer.map((s) => s.text).join(' '), {
        timeStartSec: buffer[0]!.startSec,
        timeEndSec: buffer[buffer.length - 1]!.endSec,
      });
      buffer = []; chars = 0;
    };
    for (const seg of extraction.transcript) {
      buffer.push(seg);
      chars += seg.text.length;
      if (chars >= retrievalConfig.chunkChars) flush();
    }
    flush();
  }

  for (const t of extraction.tables) {
    add('table', tableToText(t), { page: t.page, timeStartSec: t.timeSec, structured: t, artifactRef: t.tableId });
  }

  for (const v of extraction.visuals) {
    add(v.kind === 'diagram' ? 'diagram' : 'chart', visualToText(v), {
      page: v.page, timeStartSec: v.timeSec, structured: v, artifactRef: v.imageKey ?? v.visualId,
    });
  }

  return out;
}
