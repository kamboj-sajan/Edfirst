/**
 * Authentication.
 *
 * Two providers, one interface:
 *  - `oidc` verifies any OpenID Connect issuer's token against its published
 *    JWKS — Clerk, Google, Auth0. Sign-up and sign-in happen at the issuer;
 *    this service only verifies.
 *  - `local` issues and verifies its own tokens, with scrypt-hashed passwords.
 *    It exists so the app runs with no external account and is refused in
 *    connected mode.
 *
 * In both cases identity comes from the verified token. No route reads a user
 * id from a request body.
 */
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { createRemoteJWKSet, jwtVerify, SignJWT } from 'jose';
import type { Role, UserProfile } from '@edfirst/core';
import { config } from '../config.js';
import { logger } from '../logger.js';
import type { Repositories, StoredCredential } from '../repos/index.js';

const scrypt = promisify(crypto.scrypt) as (p: string, s: string, l: number) => Promise<Buffer>;

export interface AuthenticatedUser {
  userId: string;
  email: string;
  role: Role;
}

export interface AuthProvider {
  readonly kind: 'local' | 'oidc';
  verify(token: string): Promise<AuthenticatedUser | undefined>;
  issue?(user: AuthenticatedUser): Promise<{ token: string; expiresAt: string }>;
}

/* ------------------------------------------------------------ passwords */

export async function hashPassword(password: string): Promise<{ hash: string; salt: string }> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scrypt(password, salt, 64);
  return { hash: derived.toString('hex'), salt };
}

export async function verifyPassword(password: string, hash: string, salt: string): Promise<boolean> {
  const derived = await scrypt(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return expected.length === derived.length && crypto.timingSafeEqual(expected, derived);
}

/* --------------------------------------------------------- local tokens */

export function createLocalAuthProvider(): AuthProvider {
  const secret = new TextEncoder().encode(config.jwtSecret);

  return {
    kind: 'local',
    async issue(user) {
      const expiresAt = new Date(Date.now() + config.sessionTtlSec * 1000);
      const token = await new SignJWT({ email: user.email, role: user.role })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(user.userId)
        .setIssuedAt()
        .setIssuer('edfirst')
        .setAudience('edfirst-web')
        .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
        .sign(secret);
      return { token, expiresAt: expiresAt.toISOString() };
    },
    async verify(token) {
      try {
        const { payload } = await jwtVerify(token, secret, { issuer: 'edfirst', audience: 'edfirst-web' });
        if (!payload.sub) return undefined;
        return {
          userId: payload.sub,
          email: String(payload.email ?? ''),
          role: (payload.role as Role) ?? 'student',
        };
      } catch {
        return undefined;
      }
    },
  };
}

/* ---------------------------------------------------------------- OIDC */

/**
 * Creates the application's profile the first time an issuer's user appears.
 *
 * With an external issuer there is no sign-up route to hang this off: the
 * first time the application sees someone, they arrive holding a valid token
 * and nothing else. Without this they would authenticate successfully and then
 * have no profile — no role, no timezone, no streak — which looks like a
 * broken account rather than a missing record, and `EDFIRST_ADMIN_EMAIL` would
 * never be honoured because nothing ever consulted it.
 *
 * Two simultaneous first requests can both reach here. The loser's write is
 * identical to the winner's, so the race is harmless and is not worth a lock.
 */
async function provisionOidcUser(
  repos: Repositories,
  input: { userId: string; email: string; displayName: string },
): Promise<UserProfile> {
  const now = new Date().toISOString();
  const role = decideRole(undefined, input.email, (await repos.countUsers()) === 0);

  const profile: UserProfile = {
    userId: input.userId,
    email: input.email,
    displayName: input.displayName,
    role,
    preferredLanguage: 'en',
    // The client corrects this from the browser on first load; streak day
    // boundaries are computed in the learner's own zone.
    timezone: 'UTC',
    interests: [],
    leaderboardVisible: true,
    // The issuer owns verification. Reaching here means it issued a token.
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  };

  await repos.saveUser(profile);
  return profile;
}

/**
 * Any OpenID Connect issuer: Clerk, Google, Auth0, Keycloak.
 *
 * Only verification happens here. Sign-up, sign-in, password reset and social
 * connections are the issuer's job, which is the point — it is the part of
 * authentication least worth reimplementing.
 *
 * The JWKS URI is discovered from the issuer rather than constructed, because
 * the path is not the same everywhere: Google serves it from a different host
 * than its issuer identifier. Discovery happens once and the key set is then
 * cached and rotated by `jose`.
 */
export function createOidcAuthProvider(repos: Repositories): AuthProvider {
  const { issuer, jwksUri, audience, emailClaim, nameClaim } = config.auth.oidc;
  if (!issuer) {
    throw new Error(
      'OIDC authentication needs EDFIRST_OIDC_ISSUER — for example your Clerk frontend API ' +
      'URL, or https://accounts.google.com.',
    );
  }

  let keys: ReturnType<typeof createRemoteJWKSet> | undefined;
  let discovery: Promise<ReturnType<typeof createRemoteJWKSet>> | undefined;

  const keySet = async (): Promise<ReturnType<typeof createRemoteJWKSet>> => {
    if (keys) return keys;
    discovery ??= (async () => {
      let uri = jwksUri;
      if (!uri) {
        const url = `${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`;
        const res = await fetch(url);
        if (!res.ok) {
          throw new Error(
            `OIDC discovery failed at ${url} (HTTP ${res.status}). Check EDFIRST_OIDC_ISSUER, ` +
            'or set EDFIRST_OIDC_JWKS_URI directly if this issuer publishes no discovery document.',
          );
        }
        const doc = await res.json() as { jwks_uri?: string };
        if (!doc.jwks_uri) {
          throw new Error(`OIDC discovery document at ${url} contains no jwks_uri.`);
        }
        uri = doc.jwks_uri;
      }
      keys = createRemoteJWKSet(new URL(uri));
      return keys;
    })();
    return discovery;
  };

  return {
    kind: 'oidc',
    async verify(token) {
      try {
        const { payload } = await jwtVerify(token, await keySet(), {
          issuer,
          ...(audience ? { audience } : {}),
        });
        if (!payload.sub) return undefined;

        const email = String(payload[emailClaim] ?? payload.email ?? '');

        // The role lives in the application's own profile record, never in a
        // token claim — an issuer's custom claims can be shaped by whoever
        // administers the issuer, and authorisation is this service's call.
        const profile = await repos.getUser(payload.sub)
          ?? await provisionOidcUser(repos, {
            userId: payload.sub,
            email,
            displayName: String(payload[nameClaim] ?? payload.name ?? '') || email.split('@')[0] || 'Learner',
          });

        return { userId: profile.userId, email: profile.email, role: profile.role };
      } catch (error) {
        // A rejected token is answered with 401 either way, but the *reason*
        // must reach the log. The common one is a configured audience that the
        // issuer does not put in its tokens — Clerk's session tokens carry no
        // `aud` by default — and without this line that presents as sign-in
        // silently doing nothing, which is close to undebuggable from outside.
        logger.warn('oidc token rejected', {
          reason: (error as Error).message,
          issuer,
          audienceConfigured: Boolean(audience),
        });
        return undefined;
      }
    },
  };
}

export function createAuthProvider(repos: Repositories): AuthProvider {
  if (config.auth.provider === 'oidc') return createOidcAuthProvider(repos);
  if (config.mode === 'connected') {
    throw new Error(
      'Local authentication is not permitted in connected mode. Set EDFIRST_AUTH_PROVIDER=oidc ' +
      'and point EDFIRST_OIDC_ISSUER at your OpenID Connect issuer, such as Clerk or Google.',
    );
  }
  return createLocalAuthProvider();
}

/* ----------------------------------------------------------- bootstrap */

/** The very first account, or a configured address, becomes the administrator. */
export function decideRole(
  requested: Role | undefined, email: string, isFirstUser: boolean,
): Role {
  if (config.auth.bootstrapAdminEmail && email.toLowerCase() === config.auth.bootstrapAdminEmail.toLowerCase()) return 'admin';
  if (isFirstUser && config.mode === 'demo') return 'admin';
  // A self-declared "admin" is never honoured; instructor is self-serve.
  return requested === 'instructor' ? 'instructor' : 'student';
}

export type { StoredCredential, UserProfile };
