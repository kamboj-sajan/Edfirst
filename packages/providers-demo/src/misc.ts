/**
 * The remaining demo providers: vision, translation, speech, face signals,
 * notifications and the vector index.
 *
 * The rule they all follow: do the real thing where it can be done locally,
 * and say so plainly where it cannot. None of them fabricates a result.
 */
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  Chunk, FaceSignalProvider, LanguageCode, NotificationProvider, ProviderOrigin,
  SpeechProvider, StorageProvider, TranslationProvider, VectorIndexProvider,
  VisionProvider, VisualAnalysis,
} from '@edfirst/core';
import { applyAccessFilter, cosineSimilarity, translationGlossary } from '@edfirst/core';
import { DemoCapabilityError } from './extraction.js';

const origin: ProviderOrigin = { mode: 'demo', provider: 'demo-local' };

/* ---------------------------------------------------------------- vision */

/**
 * Demo vision reads a sidecar analysis if one was stored with the image (the
 * seeded sample chart has one). With no vision model available it will not
 * invent axis labels or values — it returns an explicitly uncertain result that
 * the interface renders as "not interpreted in demo mode".
 */
export function createDemoVisionProvider(storage: StorageProvider): VisionProvider {
  return {
    async describeVisual({ imageKey, page, timeSec }) {
      const sidecar = await storage.get(`${imageKey}.analysis.json`);
      if (sidecar) {
        const parsed = JSON.parse(Buffer.from(sidecar).toString('utf8')) as VisualAnalysis;
        // The stored analysis may point at the extracted figure itself.
        return { ...parsed, imageKey: parsed.imageKey ?? imageKey, page: parsed.page ?? page, timeSec: parsed.timeSec ?? timeSec };
      }
      return {
        visualId: `vis-${imageKey.replace(/[^a-z0-9]/gi, '').slice(-16)}`,
        kind: 'image',
        description:
          'A figure was detected here but has not been interpreted: demo mode has no vision model. Switch to connected mode to have it read, or the values would only be guesswork.',
        page,
        timeSec,
        imageKey,
        uncertain: true,
      };
    },
  };
}

/* ----------------------------------------------------------- translation */

/**
 * Glossary-based demo translation.
 *
 * It applies the configured technical glossary and marks the result as an
 * untranslated passthrough where it has no entry — it never pretends to have
 * translated prose it has not.
 */
export function createDemoTranslationProvider(): TranslationProvider {
  return {
    async translate({ text, from, to }) {
      if (from === to) return { text, origin };
      const glossary = translationGlossary[to] ?? {};
      let out = text;
      for (const [term, replacement] of Object.entries(glossary)) {
        out = out.replace(new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), replacement);
      }
      const marker = to === 'hi'
        ? '⚠️ डेमो मोड: केवल शब्दावली लागू की गई है, पूर्ण अनुवाद के लिए Amazon Translate कनेक्ट करें।'
        : `⚠️ Demo mode: glossary applied only. Connect Amazon Translate for a full ${to} translation.`;
      return { text: `${marker}\n\n${out}`, origin };
    },
  };
}

/* --------------------------------------------------------------- speech */

const hasBinary = async (bin: string, arg = '--version'): Promise<boolean> =>
  new Promise((resolve) => {
    const p = spawn(bin, [arg]);
    p.on('error', () => resolve(false));
    p.on('close', (code) => resolve(code === 0));
  });

/** 16-bit PCM WAV header for mono audio. */
function wavHeader(dataBytes: number, sampleRate: number): Buffer {
  const b = Buffer.alloc(44);
  b.write('RIFF', 0); b.writeUInt32LE(36 + dataBytes, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sampleRate, 24); b.writeUInt32LE(sampleRate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(dataBytes, 40);
  return b;
}

/**
 * Demo narration.
 *
 * If espeak-ng is on the PATH the audio is genuine (if robotic) speech of the
 * real note text. Otherwise it produces a correctly-timed silent track so the
 * player, section marks and seeking all still work, and the interface labels it
 * as a placeholder rather than as narration.
 */
export function createDemoSpeechProvider(): SpeechProvider {
  return {
    async synthesize({ text, language, voice }) {
      const sampleRate = 22050;
      const plain = text.replace(/[*_#>`|]/g, ' ').replace(/\s+/g, ' ').trim();

      if (await hasBinary('espeak-ng')) {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'edfirst-tts-'));
        const out = path.join(dir, 'speech.wav');
        const voiceCode = language === 'hi' ? 'hi' : 'en-us';
        try {
          await new Promise<void>((resolve, reject) => {
            const p = spawn('espeak-ng', ['-v', voiceCode, '-s', '150', '-w', out, plain.slice(0, 20000)]);
            p.on('error', reject);
            p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`espeak-ng exited ${code}`))));
          });
          const audio = await fs.readFile(out);
          const durationSec = Math.max(1, (audio.length - 44) / (sampleRate * 2));
          return {
            audio: new Uint8Array(audio),
            contentType: 'audio/wav',
            durationSec,
            origin: { mode: 'demo', provider: 'espeak-ng (local)', model: voiceCode },
          };
        } catch {
          // fall through to the silent placeholder
        } finally {
          await fs.rm(dir, { recursive: true, force: true });
        }
      }

      // ~155 words per minute is a normal narration pace.
      const wordCount = plain.split(/\s+/).filter(Boolean).length;
      const durationSec = Math.max(2, Math.round((wordCount / 155) * 60));
      const samples = durationSec * sampleRate;
      const data = Buffer.alloc(samples * 2); // silence
      void voice;
      return {
        audio: new Uint8Array(Buffer.concat([wavHeader(data.length, sampleRate), data])),
        contentType: 'audio/wav',
        durationSec,
        origin: { mode: 'demo', provider: 'demo-silent-placeholder' },
      };
    },
  };
}

/* ---------------------------------------------------------- face signals */

/**
 * Demo face detection.
 *
 * There is no real detector here, and pretending otherwise would put a fake
 * integrity judgement in front of an instructor. It reports one face with an
 * explicitly simulated origin, and the seeded flagged attempt carries its
 * signals from seed data instead.
 */
export function createDemoFaceSignalProvider(): FaceSignalProvider {
  return {
    async analyzeFrame() {
      return { faceCount: 1, confidence: 0, origin: { mode: 'demo', provider: 'demo-no-detector' } };
    },
  };
}

/* --------------------------------------------------------- notifications */

export function createDemoNotificationProvider(
  onSend?: (n: { userId: string; title: string; body: string; href?: string }) => void,
): NotificationProvider {
  return {
    async send(input) {
      // In-app notifications are stored by the API; push and email are not
      // delivered in demo mode and say so rather than reporting success.
      onSend?.(input);
      return { delivered: input.channel === 'in_app', origin };
    },
  };
}

/* ---------------------------------------------------------- vector index */

/**
 * In-process vector index. Brute-force cosine over the chunk set, with the
 * access filter applied before ranking — the same ordering guarantee the
 * OpenSearch-backed provider gives.
 */
export function createDemoVectorIndex(load: () => Promise<Chunk[]>): VectorIndexProvider {
  return {
    async upsert() { /* chunks are persisted by the repository layer */ },
    async query({ embedding, topK, filter }) {
      const chunks = await load();
      const permitted = applyAccessFilter(chunks, {
        userId: filter.userId, courseIds: filter.courseIds, lectureId: filter.lectureId,
      });
      return permitted
        .map((chunk) => ({ chunk, score: cosineSimilarity(embedding, chunk.embedding) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);
    },
    async deleteByLecture() { return 0; },
  };
}

export { DemoCapabilityError };
export type { LanguageCode };
