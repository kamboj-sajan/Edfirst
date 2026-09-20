/**
 * Amazon Transcribe and Amazon Textract, plus ffmpeg-based frame extraction.
 *
 * Transcribe and Textract are asynchronous: the job is started here and polled,
 * which is what the Step Functions state machine orchestrates in production.
 */
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  GetTranscriptionJobCommand, StartTranscriptionJobCommand, TranscribeClient,
} from '@aws-sdk/client-transcribe';
import {
  GetDocumentAnalysisCommand, StartDocumentAnalysisCommand, TextractClient,
  type Block,
} from '@aws-sdk/client-textract';
import type {
  DocumentExtractionProvider, FrameExtractionProvider, ProviderOrigin,
  StorageProvider, StructuredTable, TranscriptionProvider, TranscriptSegment,
} from '@edfirst/core';

const transcribeOrigin: ProviderOrigin = { mode: 'connected', provider: 'amazon-transcribe' };
const textractOrigin: ProviderOrigin = { mode: 'connected', provider: 'amazon-textract' };
const ffmpegOrigin: ProviderOrigin = { mode: 'connected', provider: 'ffmpeg' };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface TranscribeOptions {
  region: string;
  bucket: string;
  /** Where Transcribe writes its output JSON. */
  outputPrefix?: string;
  pollIntervalMs?: number;
  maxWaitMs?: number;
  client?: TranscribeClient;
}

interface TranscribeOutput {
  results?: {
    transcripts?: { transcript?: string }[];
    audio_segments?: { start_time?: string; end_time?: string; transcript?: string }[];
    items?: { start_time?: string; end_time?: string; alternatives?: { content?: string }[]; type?: string }[];
  };
}

export function createTranscribeProvider(
  opts: TranscribeOptions, storage: StorageProvider,
): TranscriptionProvider {
  const client = opts.client ?? new TranscribeClient({ region: opts.region });
  const outputPrefix = opts.outputPrefix ?? 'processing/transcripts/';

  return {
    async transcribe({ key, languageCode }) {
      const jobName = `edfirst-${key.replace(/[^a-zA-Z0-9-]/g, '-')}-${Date.now()}`.slice(0, 190);
      const outputKey = `${outputPrefix}${jobName}.json`;

      await client.send(new StartTranscriptionJobCommand({
        TranscriptionJobName: jobName,
        Media: { MediaFileUri: `s3://${opts.bucket}/${key}` },
        OutputBucketName: opts.bucket,
        OutputKey: outputKey,
        LanguageCode: languageCode === 'hi' ? 'hi-IN' : 'en-US',
        Settings: { ShowSpeakerLabels: false },
      }));

      const deadline = Date.now() + (opts.maxWaitMs ?? 30 * 60_000);
      while (Date.now() < deadline) {
        const status = await client.send(new GetTranscriptionJobCommand({ TranscriptionJobName: jobName }));
        const state = status.TranscriptionJob?.TranscriptionJobStatus;
        if (state === 'FAILED') {
          throw new Error(`Amazon Transcribe failed: ${status.TranscriptionJob?.FailureReason ?? 'unknown reason'}`);
        }
        if (state === 'COMPLETED') break;
        await sleep(opts.pollIntervalMs ?? 10_000);
      }

      const raw = await storage.get(outputKey);
      if (!raw) throw new Error('Amazon Transcribe finished but its output could not be read from S3.');
      const parsed = JSON.parse(Buffer.from(raw).toString('utf8')) as TranscribeOutput;

      let segments: TranscriptSegment[] = (parsed.results?.audio_segments ?? [])
        .filter((s) => s.transcript?.trim())
        .map((s) => ({
          startSec: Number(s.start_time ?? 0),
          endSec: Number(s.end_time ?? 0),
          text: s.transcript!.trim(),
        }));

      // Older output shapes have no audio_segments; rebuild from word items.
      if (!segments.length) {
        const items = parsed.results?.items ?? [];
        let buffer: { start: number; end: number; words: string[] } | undefined;
        segments = [];
        for (const item of items) {
          const word = item.alternatives?.[0]?.content ?? '';
          if (item.type === 'punctuation') {
            if (buffer) buffer.words[buffer.words.length - 1] = `${buffer.words.at(-1) ?? ''}${word}`;
            continue;
          }
          const start = Number(item.start_time ?? 0);
          const end = Number(item.end_time ?? 0);
          if (!buffer) buffer = { start, end, words: [] };
          buffer.words.push(word);
          buffer.end = end;
          if (buffer.end - buffer.start >= 12) {
            segments.push({ startSec: buffer.start, endSec: buffer.end, text: buffer.words.join(' ') });
            buffer = undefined;
          }
        }
        if (buffer) segments.push({ startSec: buffer.start, endSec: buffer.end, text: buffer.words.join(' ') });
      }

      if (!segments.length) throw new Error('Amazon Transcribe returned no speech for this video.');
      return {
        segments,
        durationSec: Math.max(...segments.map((s) => s.endSec)),
        origin: transcribeOrigin,
      };
    },
  };
}

/* -------------------------------------------------------------- Textract */

export interface TextractOptions {
  region: string;
  bucket: string;
  pollIntervalMs?: number;
  maxWaitMs?: number;
  client?: TextractClient;
}

/** Rebuilds a Textract TABLE block into rows and columns. */
function tableFromBlocks(table: Block, byId: Map<string, Block>, page: number, index: number): StructuredTable | undefined {
  const cells: Block[] = [];
  for (const rel of table.Relationships ?? []) {
    if (rel.Type !== 'CHILD') continue;
    for (const id of rel.Ids ?? []) {
      const block = byId.get(id);
      if (block?.BlockType === 'CELL') cells.push(block);
    }
  }
  if (!cells.length) return undefined;

  const textOf = (cell: Block): string => {
    const parts: string[] = [];
    for (const rel of cell.Relationships ?? []) {
      if (rel.Type !== 'CHILD') continue;
      for (const id of rel.Ids ?? []) {
        const word = byId.get(id);
        if (word?.BlockType === 'WORD' && word.Text) parts.push(word.Text);
        if (word?.BlockType === 'SELECTION_ELEMENT' && word.SelectionStatus === 'SELECTED') parts.push('X');
      }
    }
    return parts.join(' ');
  };

  const maxRow = Math.max(...cells.map((c) => c.RowIndex ?? 1));
  const maxCol = Math.max(...cells.map((c) => c.ColumnIndex ?? 1));
  const grid: string[][] = Array.from({ length: maxRow }, () => new Array<string>(maxCol).fill(''));
  for (const cell of cells) {
    const r = (cell.RowIndex ?? 1) - 1;
    const c = (cell.ColumnIndex ?? 1) - 1;
    if (grid[r]) grid[r]![c] = textOf(cell);
  }

  const headers = grid[0] ?? [];
  const rows = grid.slice(1);
  if (!headers.filter(Boolean).length || !rows.length) return undefined;

  return {
    tableId: `tbl-p${page}-${index}`,
    headers,
    rows: rows.map((r) => r.map((text) => ({ text }))),
    page,
  };
}

export function createTextractProvider(opts: TextractOptions): DocumentExtractionProvider {
  const client = opts.client ?? new TextractClient({ region: opts.region });

  return {
    async extract({ key }) {
      const started = await client.send(new StartDocumentAnalysisCommand({
        DocumentLocation: { S3Object: { Bucket: opts.bucket, Name: key } },
        // LAYOUT gives reading order and figure regions; TABLES gives structure.
        FeatureTypes: ['TABLES', 'LAYOUT'],
      }));
      const jobId = started.JobId;
      if (!jobId) throw new Error('Amazon Textract did not return a job id.');

      const blocks: Block[] = [];
      const deadline = Date.now() + (opts.maxWaitMs ?? 15 * 60_000);
      let token: string | undefined;
      let status = 'IN_PROGRESS';

      while (Date.now() < deadline) {
        const res = await client.send(new GetDocumentAnalysisCommand({ JobId: jobId, NextToken: token }));
        status = res.JobStatus ?? 'IN_PROGRESS';
        if (status === 'FAILED') throw new Error(`Amazon Textract failed: ${res.StatusMessage ?? 'unknown reason'}`);
        if (status === 'SUCCEEDED') {
          blocks.push(...(res.Blocks ?? []));
          token = res.NextToken;
          if (!token) break;
          continue;
        }
        await sleep(opts.pollIntervalMs ?? 5000);
      }
      if (status !== 'SUCCEEDED') throw new Error('Amazon Textract did not finish within the allowed time.');

      const byId = new Map(blocks.filter((b) => b.Id).map((b) => [b.Id!, b]));
      const pagesMap = new Map<number, string[]>();
      const tables: StructuredTable[] = [];
      const visualRegions: { page: number; boundingBox: { x: number; y: number; width: number; height: number } }[] = [];
      let tableIndex = 0;

      for (const block of blocks) {
        const page = block.Page ?? 1;
        if (block.BlockType === 'LINE' && block.Text) {
          pagesMap.set(page, [...(pagesMap.get(page) ?? []), block.Text]);
        }
        if (block.BlockType === 'TABLE') {
          const table = tableFromBlocks(block, byId, page, ++tableIndex);
          if (table) tables.push(table);
        }
        // LAYOUT_FIGURE marks a region a vision pass should interpret.
        if (block.BlockType === 'LAYOUT_FIGURE' && block.Geometry?.BoundingBox) {
          const bb = block.Geometry.BoundingBox;
          visualRegions.push({
            page,
            boundingBox: { x: bb.Left ?? 0, y: bb.Top ?? 0, width: bb.Width ?? 0, height: bb.Height ?? 0 },
          });
        }
      }

      const pages = [...pagesMap.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([page, lines]) => ({ page, text: lines.join('\n') }));

      return {
        pages,
        tables,
        visualRegions,
        pageCount: pages.length || Math.max(1, ...blocks.map((b) => b.Page ?? 1)),
        origin: textractOrigin,
      };
    },
  };
}

/* ----------------------------------------------------------------- frames */

const run = (bin: string, args: string[]): Promise<number> =>
  new Promise((resolve) => {
    const p = spawn(bin, args);
    p.on('error', () => resolve(-1));
    p.on('close', (code) => resolve(code ?? -1));
  });

/**
 * Frame extraction with ffmpeg. In Lambda this needs an ffmpeg layer; the
 * deployment notes say so, and this throws a clear error if the binary is
 * absent rather than silently producing no visuals.
 */
export function createFfmpegFrameProvider(storage: StorageProvider): FrameExtractionProvider {
  return {
    async extractFrames({ key, durationSec, maxFrames = 8 }) {
      const bytes = await storage.get(key);
      if (!bytes) throw new Error(`Video asset ${key} could not be read from storage.`);

      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'edfirst-frames-'));
      const file = path.join(dir, 'source.mp4');
      await fs.writeFile(file, Buffer.from(bytes));

      try {
        const code = await run('ffmpeg', ['-v', 'quiet', '-y', '-i', file,
          '-vf', `select='gt(scene,0.25)',scale=640:-1`, '-vsync', 'vfr',
          '-frames:v', String(maxFrames), path.join(dir, 'frame-%02d.jpg')]);
        if (code === -1) {
          throw new Error('ffmpeg is not available. Attach an ffmpeg layer to the processing function, or disable visual analysis for video.');
        }

        const names = (await fs.readdir(dir)).filter((f) => f.startsWith('frame-')).sort();
        const frames: { timeSec: number; imageKey: string }[] = [];
        for (let i = 0; i < names.length; i++) {
          const data = await fs.readFile(path.join(dir, names[i]!));
          const timeSec = Math.round(((i + 0.5) / Math.max(1, names.length)) * durationSec);
          const imageKey = `${key}.frames/${String(timeSec).padStart(6, '0')}.jpg`;
          await storage.put(imageKey, new Uint8Array(data), 'image/jpeg');
          frames.push({ timeSec, imageKey });
        }
        if (!frames.length) throw new Error('No representative frames could be extracted from this video.');
        return { frames, origin: ffmpegOrigin };
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    },
  };
}
