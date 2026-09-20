/**
 * Authentication.
 *
 * Two providers, one interface:
 *  - `cognito` verifies a real Amazon Cognito access/ID token against the pool
 *    JWKS. Sign-up and sign-in happen in Cognito's hosted flow or the client
 *    SDK; this service only verifies.
 *  - `local` issues and verifies its own tokens, with scrypt-hashed passwords.
 *    It exists so the app runs with no cloud account and is refused in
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
import type { Repositories, StoredCredential } from '../repos/index.js';

const scrypt = promisify(crypto.scrypt) as (p: string, s: string, l: number) => Promise<Buffer>;

export interface AuthenticatedUser {
  userId: string;
  email: string;
  role: Role;
}

export interface AuthProvider {
  readonly kind: 'local' | 'cognito';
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

/* ------------------------------------------------------------- Cognito */

export function createCognitoAuthProvider(repos: Repositories): AuthProvider {
  const { cognitoRegion, cognitoUserPoolId, cognitoClientId } = config.auth;
  if (!cognitoUserPoolId || !cognitoClientId) {
    throw new Error('Cognito authentication needs EDFIRST_COGNITO_USER_POOL_ID and EDFIRST_COGNITO_CLIENT_ID.');
  }

  const issuer = `https://cognito-idp.${cognitoRegion}.amazonaws.com/${cognitoUserPoolId}`;
  const jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));

  return {
    kind: 'cognito',
    async verify(token) {
      try {
        const { payload } = await jwtVerify(token, jwks, { issuer });
        // Accept both access tokens (client_id) and ID tokens (aud).
        const audience = (payload.aud as string | string[] | undefined) ?? payload.client_id;
        const matches = Array.isArray(audience) ? audience.includes(cognitoClientId) : audience === cognitoClientId;
        if (!matches || !payload.sub) return undefined;

        const email = String(payload.email ?? '');
        // The role lives in the application's own profile record, not in a
        // token claim a user could influence.
        const profile = await repos.getUser(payload.sub);
        return { userId: payload.sub, email: profile?.email ?? email, role: profile?.role ?? 'student' };
      } catch {
        return undefined;
      }
    },
  };
}

export function createAuthProvider(repos: Repositories): AuthProvider {
  if (config.auth.provider === 'cognito') return createCognitoAuthProvider(repos);
  if (config.mode === 'connected') {
    throw new Error('Local authentication is not permitted in connected mode. Set EDFIRST_AUTH_PROVIDER=cognito.');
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
