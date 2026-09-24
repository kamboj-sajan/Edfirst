/**
 * Object storage on any S3-compatible endpoint, with presigned upload and
 * download URLs.
 *
 * The S3 *protocol* is what this speaks, not the Amazon service: Cloudflare
 * R2, MinIO and Backblaze B2 all implement it, and presigning is part of the
 * protocol rather than of AWS. This is what lets the bundle deploy to a host
 * with an ephemeral filesystem without taking on a cloud provider.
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

export interface S3Options {
  bucket: string;
  region: string;
  client?: S3Client;
  /**
   * Custom endpoint for an S3-compatible store — Cloudflare R2, MinIO,
   * Backblaze B2. Presigning is part of the S3 protocol rather than of AWS, so
   * the signed-URL path is identical; only the host changes.
   */
  endpoint?: string;
  /**
   * Explicit credentials. Left unset, the SDK's default chain applies, which
   * is what you want on AWS and never works off it.
   */
  accessKeyId?: string;
  secretAccessKey?: string;
  /**
   * Path-style addressing (`host/bucket/key`). Required by MinIO and safe on
   * R2; AWS itself prefers virtual-hosted style, so this defaults on only when
   * a custom endpoint is set.
   */
  forcePathStyle?: boolean;
}

export function createS3StorageProvider(opts: S3Options): StorageProvider {
  const origin: ProviderOrigin = {
    mode: 'connected',
    provider: opts.endpoint ? 's3-compatible' : 'amazon-s3',
  };

  const client = opts.client ?? new S3Client({
    region: opts.region,
    ...(opts.endpoint ? { endpoint: opts.endpoint } : {}),
    ...(opts.endpoint ? { forcePathStyle: opts.forcePathStyle ?? true } : {}),
    ...(opts.accessKeyId && opts.secretAccessKey
      ? { credentials: { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey } }
      : {}),
  });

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
