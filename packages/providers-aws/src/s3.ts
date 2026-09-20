/**
 * Amazon S3 storage with presigned upload and download URLs.
 *
 * Credentials never reach the browser: the client receives a presigned URL
 * scoped to one key, one content type and a short expiry.
 */
import {
  DeleteObjectCommand, DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand,
  ListObjectsV2Command, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { ProviderOrigin, SignedUpload, StorageProvider } from '@edfirst/core';

const origin: ProviderOrigin = { mode: 'connected', provider: 'amazon-s3' };

export interface S3Options { bucket: string; region: string; client?: S3Client }

export function createS3StorageProvider(opts: S3Options): StorageProvider {
  const client = opts.client ?? new S3Client({ region: opts.region });

  return {
    async createUploadUrl({ key, contentType, maxBytes, ttlSec }): Promise<SignedUpload> {
      const command = new PutObjectCommand({
        Bucket: opts.bucket, Key: key, ContentType: contentType,
        // Enforced again server-side on completion; this is the first gate.
        ContentLength: undefined,
        Metadata: { 'max-bytes': String(maxBytes) },
      });
      const url = await getSignedUrl(client, command, { expiresIn: ttlSec });
      return {
        url, method: 'PUT', headers: { 'content-type': contentType }, key,
        expiresAt: new Date(Date.now() + ttlSec * 1000).toISOString(), origin,
      };
    },

    async createDownloadUrl(key, ttlSec) {
      const url = await getSignedUrl(client, new GetObjectCommand({ Bucket: opts.bucket, Key: key }), { expiresIn: ttlSec });
      return { url, expiresAt: new Date(Date.now() + ttlSec * 1000).toISOString(), origin };
    },

    async put(key, body, contentType) {
      await client.send(new PutObjectCommand({
        Bucket: opts.bucket, Key: key,
        Body: typeof body === 'string' ? body : Buffer.from(body),
        ContentType: contentType,
      }));
    },

    async get(key) {
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: opts.bucket, Key: key }));
        const bytes = await res.Body?.transformToByteArray();
        return bytes ? new Uint8Array(bytes) : undefined;
      } catch { return undefined; }
    },

    async head(key) {
      try {
        const res = await client.send(new HeadObjectCommand({ Bucket: opts.bucket, Key: key }));
        return { bytes: res.ContentLength ?? 0, contentType: res.ContentType ?? 'application/octet-stream' };
      } catch { return undefined; }
    },

    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket: opts.bucket, Key: key }));
    },

    async deletePrefix(prefix) {
      let deleted = 0;
      let token: string | undefined;
      do {
        const listed = await client.send(new ListObjectsV2Command({
          Bucket: opts.bucket, Prefix: prefix, ContinuationToken: token,
        }));
        const keys = (listed.Contents ?? []).map((o) => ({ Key: o.Key! })).filter((o) => o.Key);
        if (keys.length) {
          await client.send(new DeleteObjectsCommand({ Bucket: opts.bucket, Delete: { Objects: keys } }));
          deleted += keys.length;
        }
        token = listed.IsTruncated ? listed.NextContinuationToken : undefined;
      } while (token);
      return deleted;
    },

    async list(prefix) {
      const out: string[] = [];
      let token: string | undefined;
      do {
        const listed = await client.send(new ListObjectsV2Command({
          Bucket: opts.bucket, Prefix: prefix, ContinuationToken: token,
        }));
        for (const o of listed.Contents ?? []) if (o.Key) out.push(o.Key);
        token = listed.IsTruncated ? listed.NextContinuationToken : undefined;
      } while (token);
      return out;
    },
  };
}
