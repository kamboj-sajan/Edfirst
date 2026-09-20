/**
 * Amazon Translate, Polly, Rekognition, SNS and OpenSearch.
 */
import { TranslateClient, TranslateTextCommand } from '@aws-sdk/client-translate';
import { PollyClient, SynthesizeSpeechCommand, type VoiceId } from '@aws-sdk/client-polly';
import { DetectFacesCommand, RekognitionClient } from '@aws-sdk/client-rekognition';
import { PublishCommand, SNSClient } from '@aws-sdk/client-sns';
import { Client as OpenSearchClient } from '@opensearch-project/opensearch';
import type {
  Chunk, FaceSignalProvider, NotificationProvider, ProviderOrigin, SpeechProvider,
  StorageProvider, TranslationProvider, VectorIndexProvider,
} from '@edfirst/core';
import { retrievalConfig } from '@edfirst/core';

/* ------------------------------------------------------------- Translate */

export function createTranslateProvider(region: string, client?: TranslateClient): TranslationProvider {
  const translate = client ?? new TranslateClient({ region });
  const origin: ProviderOrigin = { mode: 'connected', provider: 'amazon-translate' };

  return {
    async translate({ text, from, to, glossary }) {
      // Terminology is protected by masking it before translation and
      // restoring it afterwards, so units, symbols and technical terms survive.
      const placeholders = new Map<string, string>();
      let masked = text;
      let i = 0;
      for (const term of Object.keys(glossary ?? {})) {
        const token = `⟦${i++}⟧`;
        const pattern = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi');
        if (pattern.test(masked)) {
          placeholders.set(token, glossary![term]!);
          masked = masked.replace(pattern, token);
        }
      }

      const res = await translate.send(new TranslateTextCommand({
        Text: masked, SourceLanguageCode: from, TargetLanguageCode: to,
      }));

      let out = res.TranslatedText ?? text;
      for (const [token, replacement] of placeholders) out = out.split(token).join(replacement);
      return { text: out, origin };
    },
  };
}

/* ----------------------------------------------------------------- Polly */

export function createPollyProvider(region: string, client?: PollyClient): SpeechProvider {
  const polly = client ?? new PollyClient({ region });
  const origin: ProviderOrigin = { mode: 'connected', provider: 'amazon-polly' };

  return {
    async synthesize({ text, language, voice }) {
      const plain = text.replace(/[*_#`>|]/g, ' ').replace(/\s+/g, ' ').trim();
      const res = await polly.send(new SynthesizeSpeechCommand({
        Text: plain.slice(0, 95_000),
        OutputFormat: 'mp3',
        VoiceId: voice as VoiceId,
        Engine: 'neural',
        LanguageCode: language === 'hi' ? 'hi-IN' : 'en-US',
      }));
      const bytes = await res.AudioStream?.transformToByteArray();
      if (!bytes) throw new Error('Amazon Polly returned no audio.');
      const words = plain.split(/\s+/).filter(Boolean).length;
      return {
        audio: new Uint8Array(bytes),
        contentType: 'audio/mpeg',
        durationSec: Math.max(1, Math.round((words / 155) * 60)),
        origin: { ...origin, model: voice },
      };
    },
  };
}

/* ----------------------------------------------------------- Rekognition */

/**
 * Face-presence signals only. The result is explicitly a signal for human
 * review — nothing downstream is allowed to turn it into a score.
 */
export function createRekognitionFaceProvider(
  region: string, storage: StorageProvider, client?: RekognitionClient,
): FaceSignalProvider {
  const rekognition = client ?? new RekognitionClient({ region });
  const origin: ProviderOrigin = { mode: 'connected', provider: 'amazon-rekognition' };

  return {
    async analyzeFrame({ imageKey }) {
      const bytes = await storage.get(imageKey);
      if (!bytes) return { faceCount: 0, confidence: 0, origin };
      const res = await rekognition.send(new DetectFacesCommand({
        Image: { Bytes: bytes }, Attributes: ['DEFAULT'],
      }));
      const faces = res.FaceDetails ?? [];
      return {
        faceCount: faces.length,
        confidence: faces.length ? Math.max(...faces.map((f) => f.Confidence ?? 0)) / 100 : 0,
        origin,
      };
    },
  };
}

/* ------------------------------------------------------------------- SNS */

export function createSnsNotificationProvider(
  region: string, topicArn: string, client?: SNSClient,
): NotificationProvider {
  const sns = client ?? new SNSClient({ region });
  const origin: ProviderOrigin = { mode: 'connected', provider: 'amazon-sns' };

  return {
    async send({ userId, title, body, href, channel }) {
      if (channel === 'in_app') return { delivered: true, origin };
      if (!topicArn) return { delivered: false, origin };
      await sns.send(new PublishCommand({
        TopicArn: topicArn,
        Subject: title.slice(0, 99),
        Message: JSON.stringify({ userId, title, body, href }),
        MessageAttributes: { channel: { DataType: 'String', StringValue: channel } },
      }));
      return { delivered: true, origin };
    },
  };
}

/* ------------------------------------------------------------ OpenSearch */

export interface OpenSearchOptions {
  node: string;
  index: string;
  auth?: { username: string; password: string };
  client?: OpenSearchClient;
}

/**
 * k-NN vector retrieval with the access filter pushed into the query, so an
 * unauthorised chunk is excluded by the engine rather than filtered out after
 * ranking.
 */
export function createOpenSearchIndex(opts: OpenSearchOptions): VectorIndexProvider & { ensureIndex(): Promise<void> } {
  const client = opts.client ?? new OpenSearchClient({
    node: opts.node,
    ...(opts.auth ? { auth: opts.auth } : {}),
  });

  return {
    async ensureIndex() {
      const exists = await client.indices.exists({ index: opts.index }).catch(() => ({ body: false }));
      if (exists.body) return;
      await client.indices.create({
        index: opts.index,
        body: {
          settings: { index: { knn: true } },
          mappings: {
            properties: {
              embedding: { type: 'knn_vector', dimension: retrievalConfig.embeddingDimensions },
              chunkId: { type: 'keyword' },
              courseId: { type: 'keyword' },
              lectureId: { type: 'keyword' },
              accessScope: { type: 'keyword' },
              sourceType: { type: 'keyword' },
              embeddingVersion: { type: 'keyword' },
              processingVersion: { type: 'integer' },
              page: { type: 'integer' },
              timeStartSec: { type: 'float' },
              timeEndSec: { type: 'float' },
              content: { type: 'text' },
              artifactRef: { type: 'keyword' },
              structured: { type: 'object', enabled: false },
            },
          },
        },
      });
    },

    async upsert(chunks: Chunk[]) {
      if (!chunks.length) return;
      const body = chunks.flatMap((c) => [
        { index: { _index: opts.index, _id: c.chunkId } },
        c,
      ]);
      const res = await client.bulk({ refresh: true, body });
      if (res.body.errors) {
        const first = res.body.items?.find((i: Record<string, { error?: unknown }>) => i.index?.error);
        throw new Error(`OpenSearch rejected part of the batch: ${JSON.stringify(first)}`);
      }
    },

    async query({ embedding, topK, filter }) {
      const scopes = [`user:${filter.userId}`, ...filter.courseIds.map((c) => `course:${c}`)];
      const must: Record<string, unknown>[] = [{ terms: { accessScope: scopes } }];
      if (filter.lectureId) must.push({ term: { lectureId: filter.lectureId } });

      const res = await client.search({
        index: opts.index,
        body: {
          size: topK,
          query: {
            bool: {
              filter: must,
              must: [{ knn: { embedding: { vector: embedding, k: topK } } }],
            },
          },
        },
      });

      const hits = (res.body.hits?.hits ?? []) as unknown as { _source?: Chunk; _score?: number }[];
      return hits
        .filter((h): h is { _source: Chunk; _score?: number } => !!h._source)
        .map((h) => ({ chunk: h._source, score: h._score ?? 0 }));
    },

    async deleteByLecture(lectureId: string) {
      const res = await client.deleteByQuery({
        index: opts.index, refresh: true,
        body: { query: { term: { lectureId } } },
      });
      return Number((res.body as { deleted?: number }).deleted ?? 0);
    },
  };
}
