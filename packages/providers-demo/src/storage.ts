/**
 * Local-filesystem object storage with genuinely signed URLs.
 *
 * The signature scheme is the same shape as an S3 presigned URL — key, expiry
 * and an HMAC over both — so the API and the browser exercise the real code
 * path. Only the backing store differs.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ProviderOrigin, SignedUpload, StorageProvider } from '@edfirst/core';

export interface DemoStorageOptions {
  /** Directory that holds the objects. Created on demand. */
  root: string;
  /** Base URL of the API that serves and accepts the signed URLs. */
  publicBaseUrl: string;
  /** HMAC key. Server-side only; never sent to a client. */
  signingSecret: string;
}

const origin: ProviderOrigin = { mode: 'demo', provider: 'local-filesystem' };

export function signObjectUrl(
  opts: Pick<DemoStorageOptions, 'publicBaseUrl' | 'signingSecret'>,
  key: string,
  ttlSec: number,
  op: 'get' | 'put',
  contentType?: string,
): { url: string; expiresAt: string } {
  const expires = Math.floor(Date.now() / 1000) + ttlSec;
  const signature = signature_(opts.signingSecret, key, expires, op);
  const params = new URLSearchParams({ key, expires: String(expires), op, sig: signature });
  if (contentType) params.set('ct', contentType);
  return {
    url: `${opts.publicBaseUrl.replace(/\/$/, '')}/v1/objects?${params.toString()}`,
    expiresAt: new Date(expires * 1000).toISOString(),
  };
}

const signature_ = (secret: string, key: string, expires: number, op: string): string =>
  createHmac('sha256', secret).update(`${op}\n${key}\n${expires}`).digest('hex');

export function verifyObjectUrl(
  secret: string,
  params: { key?: string; expires?: string; op?: string; sig?: string },
): { ok: true; key: string } | { ok: false; reason: string } {
  const { key, expires, op, sig } = params;
  if (!key || !expires || !op || !sig) return { ok: false, reason: 'missing signature parameters' };
  if (Number(expires) * 1000 < Date.now()) return { ok: false, reason: 'signature expired' };
  const expected = signature_(secret, key, Number(expires), op);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(sig, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: 'invalid signature' };
  return { ok: true, key };
}

/** Keys are namespaced paths; traversal outside the root is rejected. */
function resolveKey(root: string, key: string): string {
  const clean = key.replace(/^\/+/, '');
  const full = path.resolve(root, clean);
  if (!full.startsWith(path.resolve(root))) throw new Error('invalid object key');
  return full;
}

export function createDemoStorageProvider(opts: DemoStorageOptions): StorageProvider {
  const ensureDir = async (file: string) => fs.mkdir(path.dirname(file), { recursive: true });

  return {
    async createUploadUrl({ key, contentType, ttlSec }): Promise<SignedUpload> {
      const { url, expiresAt } = signObjectUrl(opts, key, ttlSec, 'put', contentType);
      return { url, method: 'PUT', headers: { 'content-type': contentType }, key, expiresAt, origin };
    },
    async createDownloadUrl(key, ttlSec) {
      const { url, expiresAt } = signObjectUrl(opts, key, ttlSec, 'get');
      return { url, expiresAt, origin };
    },
    async put(key, body, _contentType) {
      const file = resolveKey(opts.root, key);
      await ensureDir(file);
      await fs.writeFile(file, typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body));
      await fs.writeFile(`${file}.meta`, JSON.stringify({ contentType: _contentType }), 'utf8');
    },
    async get(key) {
      try { return new Uint8Array(await fs.readFile(resolveKey(opts.root, key))); }
      catch { return undefined; }
    },
    async head(key) {
      try {
        const file = resolveKey(opts.root, key);
        const stat = await fs.stat(file);
        let contentType = 'application/octet-stream';
        try { contentType = JSON.parse(await fs.readFile(`${file}.meta`, 'utf8')).contentType ?? contentType; } catch { /* no sidecar */ }
        return { bytes: stat.size, contentType };
      } catch { return undefined; }
    },
    async delete(key) {
      const file = resolveKey(opts.root, key);
      await fs.rm(file, { force: true });
      await fs.rm(`${file}.meta`, { force: true });
    },
    async deletePrefix(prefix) {
      const dir = resolveKey(opts.root, prefix);
      let count = 0;
      try {
        const walk = async (d: string): Promise<void> => {
          for (const entry of await fs.readdir(d, { withFileTypes: true })) {
            const p = path.join(d, entry.name);
            if (entry.isDirectory()) await walk(p);
            else { await fs.rm(p, { force: true }); if (!p.endsWith('.meta')) count += 1; }
          }
        };
        await walk(dir);
        await fs.rm(dir, { recursive: true, force: true });
      } catch { /* nothing stored under this prefix */ }
      return count;
    },
    async list(prefix) {
      const dir = resolveKey(opts.root, prefix);
      const out: string[] = [];
      const walk = async (d: string, rel: string): Promise<void> => {
        let entries;
        try { entries = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
          if (entry.name.endsWith('.meta')) continue;
          const next = path.join(rel, entry.name);
          if (entry.isDirectory()) await walk(path.join(d, entry.name), next);
          else out.push(path.posix.join(prefix, next.split(path.sep).join('/')));
        }
      };
      await walk(dir, '');
      return out;
    },
  };
}
