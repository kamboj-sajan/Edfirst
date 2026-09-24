/**
 * Transcription: existing captions first, Gemini second.
 *
 * The caption path is reused from the demo providers because it is not a
 * simulation — parsing a .vtt that shipped with the lecture is the real
 * transcript, it is exact rather than inferred, and it costs nothing. Speech
 * recognition only runs when there is no caption track to read, which is both
 * cheaper and more accurate in the common case of a recorded lecture that
 * already has subtitles.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { createDemoTranscriptionProvider } from '@edfirst/providers-demo';
import type {
  ProviderOrigin, StorageProvider, TranscriptionProvider, TranscriptSegment,
} from '@edfirst/core';

export interface GeminiTranscriptionOptions {
  apiKey: string;
  model?: string;
  storage: StorageProvider;
}

export const GEMINI_DEFAULT_TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';

const segmentSchema = {
  type: 'object',
  required: ['segments'],
  properties: {
    segments: {
      type: 'array',
      items: {
        type: 'object',
        required: ['startSec', 'endSec', 'text'],
        properties: {
          startSec: { type: 'number' },
          endSec: { type: 'number' },
          text: { type: 'string' },
          speaker: { type: 'string' },
        },
      },
    },
  },
};

/** The Files API reports PROCESSING until the media is ready to reference. */
async function waitForActive(
  ai: GoogleGenAI, name: string, timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const file = await ai.files.get({ name });
    if (file.state === 'ACTIVE') return;
    if (file.state === 'FAILED') {
      throw new Error(`Gemini could not process the uploaded media: ${file.error?.message ?? 'no reason given'}`);
    }
    if (Date.now() > deadline) {
      throw new Error('Gemini did not finish processing the uploaded media within the timeout.');
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

export function createSelfHostTranscriptionProvider(
  opts: GeminiTranscriptionOptions,
): TranscriptionProvider {
  const captions = createDemoTranscriptionProvider(opts.storage);
  const model = opts.model || GEMINI_DEFAULT_TRANSCRIBE_MODEL;
  const ai = new GoogleGenAI({ apiKey: opts.apiKey });
  const origin: ProviderOrigin = { mode: 'connected', provider: 'gemini', model };

  return {
    async transcribe(input) {
      // 1. A caption track, if the lecture has one. Exact, instant, free.
      try {
        const result = await captions.transcribe(input);
        if (result.segments.length) {
          return {
            ...result,
            // Relabelled, not re-originated: the parse is genuinely real, and
            // reporting it as `demo` here would put a Simulated badge on a
            // transcript that came verbatim from the uploaded file.
            origin: { mode: 'connected', provider: 'caption-track' },
          };
        }
      } catch {
        // No caption track. Fall through to recognition.
      }

      // 2. Speech recognition.
      const bytes = await opts.storage.get(input.key);
      if (!bytes) {
        throw new Error(`Transcription could not read the stored media ${input.key}.`);
      }

      const tmp = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'edfirst-')), path.basename(input.key));
      await fs.writeFile(tmp, Buffer.from(bytes));

      try {
        const uploaded = await ai.files.upload({ file: tmp });
        if (!uploaded.name || !uploaded.uri) {
          throw new Error('Gemini did not return a file reference for the uploaded media.');
        }
        await waitForActive(ai, uploaded.name, 10 * 60 * 1000);

        const response = await ai.models.generateContent({
          model,
          contents: [{
            role: 'user',
            parts: [
              { fileData: { fileUri: uploaded.uri, mimeType: uploaded.mimeType ?? 'video/mp4' } },
              {
                text:
                  'Transcribe this lecture verbatim. Break the transcript into segments of one ' +
                  'or two sentences, each with its start and end time in seconds measured from ' +
                  'the beginning of the recording. Transcribe only what is spoken; do not ' +
                  'summarise, translate, or add commentary.',
              },
            ],
          }],
          config: {
            responseMimeType: 'application/json',
            responseJsonSchema: segmentSchema,
          },
        });

        const text = response.text;
        if (!text) {
          throw new Error(`Gemini returned no transcript for ${input.key}.`);
        }

        const parsed = JSON.parse(text) as { segments: TranscriptSegment[] };
        const segments = (parsed.segments ?? []).filter((s) => s.text?.trim());
        if (!segments.length) {
          throw new Error(
            `Gemini returned an empty transcript for ${input.key}. The media may have no speech.`,
          );
        }

        const durationSec = input.durationHintSec
          ?? Math.max(...segments.map((s) => s.endSec));

        // Best effort: the uploaded copy is not needed once transcribed, and
        // leaving it costs quota against the Files API's storage limit.
        await ai.files.delete({ name: uploaded.name }).catch(() => undefined);

        return { segments, durationSec, origin };
      } finally {
        await fs.rm(path.dirname(tmp), { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}
