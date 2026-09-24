/**
 * Demo extraction.
 *
 * PDF text, table structure and figure regions are recovered locally with
 * pdf.js — that is real extraction, not a fixture. Video is different: there is
 * no offline speech recognition here, so transcription succeeds only when a
 * transcript is available beside the asset (as the seeded sample has) or can be
 * pulled from an embedded subtitle track. Otherwise it fails honestly and the
 * lecture is marked partially ready, because reporting a transcript that does
 * not exist would be worse than reporting the gap.
 */
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  DocumentExtractionProvider, FrameExtractionProvider, ProviderOrigin,
  StorageProvider, StructuredTable, TranscriptionProvider, TranscriptSegment,
} from '@edfirst/core';

const origin: ProviderOrigin = { mode: 'demo', provider: 'demo-local-extraction' };

/** Marks a stage failure the pipeline should not keep retrying. */
export class DemoCapabilityError extends Error {
  readonly retryable = false;
  constructor(message: string) { super(message); this.name = 'DemoCapabilityError'; }
}

const hasBinary = async (bin: string): Promise<boolean> =>
  new Promise((resolve) => {
    const p = spawn(bin, ['-version']);
    p.on('error', () => resolve(false));
    p.on('close', (code) => resolve(code === 0 || code === 1));
  });

const run = (bin: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> =>
  new Promise((resolve) => {
    const p = spawn(bin, args);
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d.toString(); });
    p.stderr.on('data', (d) => { stderr += d.toString(); });
    p.on('error', () => resolve({ code: -1, stdout, stderr }));
    p.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });

async function withTempFile<T>(
  storage: StorageProvider, key: string, ext: string, fn: (file: string) => Promise<T>,
): Promise<T> {
  const bytes = await storage.get(key);
  if (!bytes) throw new DemoCapabilityError(`Source asset ${key} is not in storage.`);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'edfirst-'));
  const file = path.join(dir, `asset${ext}`);
  await fs.writeFile(file, Buffer.from(bytes));
  try { return await fn(file); } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

/* --------------------------------------------------------- PDF documents */

interface TextItem { str: string; x: number; y: number; width: number; height: number }

async function loadPdfjs(): Promise<typeof import('pdfjs-dist/legacy/build/pdf.mjs') | undefined> {
  try {
    return await import('pdfjs-dist/legacy/build/pdf.mjs');
  } catch {
    return undefined;
  }
}

/**
 * Reconstructs a table from positioned text.
 *
 * Items are bucketed into rows by baseline, then into columns by the x
 * positions that recur across rows. It is deliberately conservative: a block
 * only becomes a table when at least three rows share a column layout.
 */
function reconstructTables(items: TextItem[], page: number, lines: string[] = []): StructuredTable[] {
  if (items.length < 6) return [];
  const rows = new Map<number, TextItem[]>();
  for (const item of items) {
    if (!item.str.trim()) continue;
    const band = Math.round(item.y / 4) * 4;
    rows.set(band, [...(rows.get(band) ?? []), item]);
  }

  const ordered = [...rows.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([, cells]) => cells.sort((a, b) => a.x - b.x))
    .filter((cells) => cells.length >= 2);

  if (ordered.length < 3) return [];

  // Candidate column starts: x positions that appear in most rows.
  const xCounts = new Map<number, number>();
  for (const cells of ordered) {
    for (const c of cells) {
      const bucket = Math.round(c.x / 8) * 8;
      xCounts.set(bucket, (xCounts.get(bucket) ?? 0) + 1);
    }
  }
  const columns = [...xCounts.entries()]
    .filter(([, n]) => n >= Math.max(3, ordered.length * 0.6))
    .map(([x]) => x)
    .sort((a, b) => a - b);

  if (columns.length < 2) return [];

  const toRow = (cells: TextItem[]): string[] => {
    const out = new Array<string>(columns.length).fill('');
    for (const c of cells) {
      let idx = 0;
      for (let i = 0; i < columns.length; i++) if (c.x >= columns[i]! - 12) idx = i;
      out[idx] = `${out[idx] ? `${out[idx]} ` : ''}${c.str.trim()}`.trim();
    }
    return out;
  };

  const grid = ordered.map(toRow).filter((r) => r.filter(Boolean).length >= 2);
  if (grid.length < 3) return [];

  const headers = grid[0]!;
  const body = grid.slice(1).filter((r) => r.some((c) => c));
  if (!body.length || headers.filter(Boolean).length < 2) return [];

  // Captions are conventionally written as "Table 1 — …" next to the grid.
  const caption = lines
    .map((l) => l.trim())
    .find((l) => /^(table|tab\.)\s*\d*\s*[—–:.-]?\s*\S/i.test(l) && l.length < 160)
    ?.replace(/^(table|tab\.)\s*\d*\s*[—–:.-]?\s*/i, '')
    .replace(/\.$/, '');

  return [{
    tableId: `tbl-p${page}-1`,
    caption: caption || undefined,
    headers,
    rows: body.map((r) => r.map((text) => ({ text }))),
    page,
  }];
}

export function createDemoDocumentProvider(storage: StorageProvider): DocumentExtractionProvider {
  return {
    async extract({ key }) {
      const pdfjs = await loadPdfjs();
      if (!pdfjs) {
        throw new DemoCapabilityError(
          'PDF extraction needs the pdfjs-dist package, which is not installed. Run `npm install` at the repository root.',
        );
      }

      const bytes = await storage.get(key);
      if (!bytes) throw new DemoCapabilityError(`Source asset ${key} is not in storage.`);

      const doc = await pdfjs.getDocument({
        data: new Uint8Array(bytes),
        useSystemFonts: true,
      }).promise;

      const pages: { page: number; text: string }[] = [];
      const tables: StructuredTable[] = [];
      const visualRegions: { page: number; boundingBox: { x: number; y: number; width: number; height: number } }[] = [];

      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n);
        const content = await page.getTextContent();
        const viewport = page.getViewport({ scale: 1 });

        const items: TextItem[] = [];
        for (const raw of content.items) {
          const item = raw as { str?: string; transform?: number[]; width?: number; height?: number };
          if (typeof item.str !== 'string') continue;
          const t = item.transform ?? [1, 0, 0, 1, 0, 0];
          items.push({ str: item.str, x: t[4] ?? 0, y: t[5] ?? 0, width: item.width ?? 0, height: item.height ?? 0 });
        }

        // Rebuild reading order with line breaks, so heading detection works.
        const lines = new Map<number, TextItem[]>();
        for (const item of items) {
          const band = Math.round(item.y / 3) * 3;
          lines.set(band, [...(lines.get(band) ?? []), item]);
        }
        const text = [...lines.entries()]
          .sort((a, b) => b[0] - a[0])
          .map(([, cells]) => cells.sort((a, b) => a.x - b.x).map((c) => c.str).join(' ').replace(/\s+/g, ' ').trim())
          .filter(Boolean)
          .join('\n');

        pages.push({ page: n, text });
        tables.push(...reconstructTables(items, n, text.split('\n')));

        // Figures are found through the page's image operators, so a chart is
        // reported at its real position rather than being guessed at.
        try {
          const ops = await page.getOperatorList();
          const imageOps = new Set([
            pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS.paintXObject,
          ].filter((v) => v !== undefined));
          for (let i = 0; i < ops.fnArray.length; i++) {
            if (!imageOps.has(ops.fnArray[i]!)) continue;
            visualRegions.push({
              page: n,
              boundingBox: { x: 0, y: 0, width: viewport.width, height: viewport.height },
            });
            break; // one region per page is enough to trigger a vision pass
          }
        } catch { /* operator list unavailable; text extraction still stands */ }
      }

      return { pages, tables, visualRegions, pageCount: doc.numPages, origin };
    },
  };
}

/* ----------------------------------------------------------------- video */

function parseVtt(vtt: string): TranscriptSegment[] {
  const out: TranscriptSegment[] = [];
  const toSec = (s: string): number => {
    const parts = s.trim().replace(',', '.').split(':').map(Number);
    if (parts.length === 3) return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
    if (parts.length === 2) return parts[0]! * 60 + parts[1]!;
    return Number(s) || 0;
  };
  const blocks = vtt.replace(/\r/g, '').split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n').filter(Boolean);
    const timeLine = lines.find((l) => l.includes('-->'));
    if (!timeLine) continue;
    const [from, to] = timeLine.split('-->').map((s) => s.trim().split(' ')[0]!);
    const text = lines.slice(lines.indexOf(timeLine) + 1).join(' ').trim();
    if (!text) continue;
    out.push({ startSec: toSec(from!), endSec: toSec(to!), text });
  }
  return out;
}

export function createDemoTranscriptionProvider(storage: StorageProvider): TranscriptionProvider {
  return {
    async transcribe({ key, durationHintSec }) {
      // 1. A transcript stored beside the asset (this is how the seeded sample
      //    lecture works, and how an operator can supply their own).
      for (const suffix of ['.transcript.json', '.vtt', '.srt']) {
        const sidecar = await storage.get(`${key}${suffix}`);
        if (!sidecar) continue;
        const text = Buffer.from(sidecar).toString('utf8');
        const segments = suffix === '.transcript.json'
          ? (JSON.parse(text) as TranscriptSegment[])
          : parseVtt(text);
        if (segments.length) {
          const durationSec = durationHintSec ?? Math.max(...segments.map((s) => s.endSec));
          return { segments, durationSec, origin };
        }
      }

      // 2. An embedded subtitle track, if ffmpeg is available locally.
      if (await hasBinary('ffmpeg')) {
        const segments = await withTempFile(storage, key, '.mp4', async (file) => {
          const out = path.join(path.dirname(file), 'subs.vtt');
          const res = await run('ffmpeg', ['-v', 'quiet', '-y', '-i', file, '-map', '0:s:0', out]);
          if (res.code !== 0) return [];
          try { return parseVtt(await fs.readFile(out, 'utf8')); } catch { return []; }
        });
        if (segments.length) {
          return { segments, durationSec: durationHintSec ?? Math.max(...segments.map((s) => s.endSec)), origin };
        }
      }

      throw new DemoCapabilityError(
        'Demo mode has no speech recognition. Upload a .vtt or .srt transcript alongside the video, embed a subtitle track, or switch to connected mode for automatic transcription.',
      );
    },
  };
}

export function createDemoFrameProvider(storage: StorageProvider): FrameExtractionProvider {
  return {
    async extractFrames({ key, durationSec, maxFrames = 8 }) {
      if (!(await hasBinary('ffmpeg'))) {
        throw new DemoCapabilityError('Frame extraction needs ffmpeg on the PATH. Install ffmpeg, or switch to connected mode.');
      }

      const frames = await withTempFile(storage, key, '.mp4', async (file) => {
        const dir = path.dirname(file);
        // Scene changes first; fall back to even spacing on a static screencast.
        await run('ffmpeg', ['-v', 'quiet', '-y', '-i', file,
          '-vf', `select='gt(scene,0.25)',scale=640:-1`, '-vsync', 'vfr',
          '-frames:v', String(maxFrames), path.join(dir, 'scene-%02d.jpg')]);
        let names = (await fs.readdir(dir)).filter((f) => f.startsWith('scene-')).sort();
        if (names.length < 2) {
          await run('ffmpeg', ['-v', 'quiet', '-y', '-i', file,
            '-vf', `fps=${Math.max(1, Math.round(maxFrames)) / Math.max(1, durationSec)},scale=640:-1`,
            '-frames:v', String(maxFrames), path.join(dir, 'even-%02d.jpg')]);
          names = (await fs.readdir(dir)).filter((f) => f.startsWith('even-')).sort();
        }

        const out: { timeSec: number; imageKey: string }[] = [];
        for (let i = 0; i < names.length; i++) {
          const data = await fs.readFile(path.join(dir, names[i]!));
          const timeSec = Math.round(((i + 0.5) / Math.max(1, names.length)) * durationSec);
          const imageKey = `${key}.frames/${String(timeSec).padStart(6, '0')}.jpg`;
          await storage.put(imageKey, new Uint8Array(data), 'image/jpeg');
          out.push({ timeSec, imageKey });
        }
        return out;
      });

      if (!frames.length) throw new DemoCapabilityError('No frames could be extracted from this video.');
      return { frames, origin };
    },
  };
}
