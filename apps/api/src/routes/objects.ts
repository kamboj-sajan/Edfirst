/**
 * Serves objects for signed URLs in demo mode.
 *
 * In connected mode the browser talks to S3 directly and these endpoints are
 * never used. Every request must carry a valid HMAC signature and an unexpired
 * deadline, so a key on its own grants nothing.
 */
import { Router } from 'express';
import { verifyObjectUrl } from '@edfirst/providers-demo';
import { config } from '../config.js';
import { forbidden, handler, notFound } from '../middleware.js';
import { providers } from '../services/providers.js';

export function objectRoutes(): Router {
  const router = Router();

  const verify = (query: Record<string, unknown>, op: 'get' | 'put') => {
    const result = verifyObjectUrl(config.storageSigningSecret, {
      key: query.key as string | undefined,
      expires: query.expires as string | undefined,
      op: query.op as string | undefined,
      sig: query.sig as string | undefined,
    });
    if (!result.ok) throw forbidden(`That link is not valid: ${result.reason}.`);
    if (query.op !== op) throw forbidden('That link cannot be used for this operation.');
    return result.key;
  };

  router.get('/objects', handler(async (req, res) => {
    const key = verify(req.query as Record<string, unknown>, 'get');
    const storage = providers().storage;
    const meta = await storage.head(key);
    const bytes = await storage.get(key);
    if (!bytes || !meta) throw notFound('That object does not exist.');

    res.setHeader('content-type', meta.contentType);
    res.setHeader('content-length', String(meta.bytes));
    res.setHeader('cache-control', 'private, max-age=300');
    res.setHeader('accept-ranges', 'bytes');

    // Range support, so the video player can seek.
    const range = req.header('range');
    if (range) {
      const match = range.match(/bytes=(\d*)-(\d*)/);
      if (match) {
        const start = match[1] ? Number(match[1]) : 0;
        const end = match[2] ? Number(match[2]) : meta.bytes - 1;
        if (start < meta.bytes) {
          res.status(206);
          res.setHeader('content-range', `bytes ${start}-${end}/${meta.bytes}`);
          res.setHeader('content-length', String(end - start + 1));
          res.end(Buffer.from(bytes).subarray(start, end + 1));
          return;
        }
      }
    }
    res.end(Buffer.from(bytes));
  }));

  router.put('/objects', handler(async (req, res) => {
    const key = verify(req.query as Record<string, unknown>, 'put');
    const contentType = (req.query.ct as string) ?? req.header('content-type') ?? 'application/octet-stream';

    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', resolve);
      req.on('error', reject);
    });

    await providers().storage.put(key, new Uint8Array(Buffer.concat(chunks)), contentType);
    res.status(200).json({ key, bytes: Buffer.concat(chunks).length });
  }));

  return router;
}
