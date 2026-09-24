/**
 * Request middleware: identity, validation, rate limiting and error shaping.
 */
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { ZodType } from 'zod';
import type { Principal, Role } from '@edfirst/core';
import { rateLimits } from '@edfirst/core';
import { logger } from './logger.js';
import type { AuthProvider } from './auth/index.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      requestId: string;
      principal?: Principal;
      validated?: unknown;
    }
  }
}

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const badRequest = (m: string, details?: unknown) => new HttpError(400, m, 'bad_request', details);
export const unauthorized = (m = 'Sign in to continue.') => new HttpError(401, m, 'unauthorized');
export const forbidden = (m = 'You do not have access to this.') => new HttpError(403, m, 'forbidden');
export const notFound = (m = 'Not found.') => new HttpError(404, m, 'not_found');
export const conflict = (m: string) => new HttpError(409, m, 'conflict');
export const tooMany = (m = 'Too many requests. Try again shortly.') => new HttpError(429, m, 'rate_limited');
export const unavailable = (m: string, details?: unknown) => new HttpError(503, m, 'unavailable', details);

export function requestId(req: Request, res: Response, next: NextFunction): void {
  req.requestId = (req.header('x-request-id') ?? crypto.randomUUID()).slice(0, 64);
  res.setHeader('x-request-id', req.requestId);
  next();
}

/** Attaches the principal when a valid token is present; never rejects. */
export function attachPrincipal(auth: AuthProvider) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const header = req.header('authorization');
    const bearer = header?.startsWith('Bearer ') ? header.slice(7) : undefined;

    // The session cookie is only ever set by local auth, which signs with a
    // symmetric key. When an external issuer is configured the cookie can only
    // be a leftover from a previous local-auth session, and feeding it to a
    // JWKS verifier fails with `Unsupported "alg" value for a JSON Web Key
    // Set` — an error that reads as a broken issuer setup and sends you
    // looking in entirely the wrong place.
    const cookie = auth.kind === 'local'
      ? (req as Request & { cookies?: Record<string, string> }).cookies?.edfirst_session
      : undefined;

    const token = bearer ?? cookie;
    if (!token) return next();
    const user = await auth.verify(token);
    if (user) req.principal = { userId: user.userId, role: user.role, email: user.email };
    next();
  };
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.principal) return next(unauthorized());
  next();
}

export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.principal) return next(unauthorized());
    if (!roles.includes(req.principal.role)) return next(forbidden());
    next();
  };
}

/** Validates the body and replaces it with the parsed value. */
export function validate<T>(schema: ZodType<T>) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body ?? {});
    if (!result.success) {
      return next(badRequest('That request is not valid.', result.error.issues.map((i) => ({
        path: i.path.join('.'), message: i.message,
      }))));
    }
    req.validated = result.data;
    next();
  };
}

export function validateQuery<T>(schema: ZodType<T>) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.query ?? {});
    if (!result.success) {
      return next(badRequest('Those query parameters are not valid.', result.error.issues.map((i) => ({
        path: i.path.join('.'), message: i.message,
      }))));
    }
    req.validated = result.data;
    next();
  };
}

export const body = <T>(req: Request): T => req.validated as T;

/** Express 5 types a route parameter as `string | string[]`; ours are always
 *  single values, and this keeps the cast in one place. */
export const param = (req: Request, name: string): string => {
  const value = req.params[name as keyof typeof req.params];
  return Array.isArray(value) ? String(value[0] ?? '') : String(value ?? '');
};

/**
 * Fixed-window rate limiter, in memory.
 *
 * Adequate for a single node and for the expensive AI endpoints it guards. A
 * multi-node deployment should point this at a shared counter; see
 * `docs/DEPLOY-VERCEL-RENDER.md`.
 */
const buckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(kind: keyof typeof rateLimits) {
  const limit = rateLimits[kind];
  return (req: Request, res: Response, next: NextFunction): void => {
    const identity = req.principal?.userId ?? req.ip ?? 'anonymous';
    const key = `${kind}:${identity}`;
    const now = Date.now();
    const bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + limit.windowSec * 1000 });
      res.setHeader('x-ratelimit-remaining', String(limit.max - 1));
      return next();
    }
    if (bucket.count >= limit.max) {
      res.setHeader('retry-after', String(Math.ceil((bucket.resetAt - now) / 1000)));
      return next(tooMany());
    }
    bucket.count += 1;
    res.setHeader('x-ratelimit-remaining', String(limit.max - bucket.count));
    next();
  };
}

/** Wraps an async handler so a rejection reaches the error middleware. */
export const handler = (
  fn: (req: Request, res: Response) => Promise<unknown>,
) => (req: Request, res: Response, next: NextFunction): void => {
  fn(req, res).catch(next);
};

export function errorHandler(
  error: unknown, req: Request, res: Response, _next: NextFunction,
): void {
  const http = error instanceof HttpError
    ? error
    : new HttpError(
        (error as { status?: number }).status ?? 500,
        (error as Error).message || 'Something went wrong.',
      );

  const level = http.status >= 500 ? 'error' : 'warn';
  logger[level]('request failed', {
    requestId: req.requestId,
    route: `${req.method} ${req.path}`,
    status: http.status,
    userId: req.principal?.userId,
    code: http.code,
    // The message is ours, not user content, so it is safe to log.
    reason: http.status >= 500 ? (error as Error).stack?.split('\n')[0] : http.message,
  });

  res.status(http.status).json({
    error: {
      code: http.code ?? (http.status >= 500 ? 'internal' : 'error'),
      // A 500's internals are not described to the caller.
      message: http.status >= 500 ? 'Something went wrong on our side. The problem has been logged.' : http.message,
      details: http.status >= 500 ? undefined : http.details,
      requestId: req.requestId,
    },
  });
}
