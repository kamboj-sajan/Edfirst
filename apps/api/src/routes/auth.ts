/**
 * Authentication, onboarding, profile and wallet linking.
 *
 * Identity always comes from the verified token. The only place a user id
 * appears in a request is nowhere: every handler reads `req.principal`.
 */
import crypto from 'node:crypto';
import { Router } from 'express';
import {
  defaultLanguage, forgotPasswordSchema, newId, onboardingSchema, profileUpdateSchema,
  resetPasswordSchema, signInSchema, signUpSchema, toChecksumAddress, verifySchema,
  walletLinkSchema, type Role, type UserProfile,
} from '@edfirst/core';
import { config } from '../config.js';
import { logger } from '../logger.js';
import {
  badRequest, body, conflict, forbidden, handler, notFound, rateLimit, requireAuth,
  unauthorized, validate,
} from '../middleware.js';
import { repositories } from '../repos/index.js';
import { providers } from './../services/providers.js';
import { decideRole, hashPassword, verifyPassword, type AuthProvider } from '../auth/index.js';
import { award, pointsTotal } from '../services/gamification.js';

export function authRoutes(auth: AuthProvider): Router {
  const router = Router();
  const repos = repositories();

  const setSession = async (res: import('express').Response, user: { userId: string; email: string; role: Role }) => {
    if (!auth.issue) return undefined;
    const { token, expiresAt } = await auth.issue(user);
    res.cookie('edfirst_session', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.publicApiUrl.startsWith('https'),
      maxAge: config.sessionTtlSec * 1000,
      path: '/',
    });
    return { token, expiresAt };
  };

  /**
   * Local sign-up. In connected mode the OIDC issuer owns this flow and the
   * endpoint refuses rather than creating a second, weaker account system.
   */
  router.post('/signup', rateLimit('default'), validate(signUpSchema), handler(async (req, res) => {
    if (auth.kind !== 'local') {
      throw badRequest('This deployment signs up through its identity provider. Use the hosted sign-up flow.');
    }
    const settings = await repos.getPlatformSettings();
    if (!settings.registrationOpen) throw forbidden('Registration is currently closed.');

    const input = body<import('zod').infer<typeof signUpSchema>>(req);
    const email = input.email.toLowerCase();
    if (await repos.getCredential(email)) throw conflict('An account with that email already exists.');

    const role = decideRole(input.role as Role | undefined, email, (await repos.countUsers()) === 0);

    const userId = newId('usr');
    const { hash, salt } = await hashPassword(input.password);
    // A demo deployment cannot deliver mail, so the code is logged rather than
    // silently discarded, and the account is usable immediately.
    const verificationCode = crypto.randomInt(100000, 999999).toString();

    await repos.saveCredential({
      email, userId, passwordHash: hash, salt, verificationCode,
      verified: config.mode === 'demo', createdAt: new Date().toISOString(),
    });

    const profile: UserProfile = {
      userId, email, displayName: input.displayName, role,
      preferredLanguage: defaultLanguage,
      timezone: 'UTC', interests: [],
      leaderboardVisible: true,
      emailVerified: config.mode === 'demo',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await repos.saveUser(profile);

    logger.info('account created', { userId, role, verificationCode: config.mode === 'demo' ? verificationCode : '[sent]' });
    const session = await setSession(res, { userId, email, role });
    res.status(201).json({ profile, session, verificationRequired: config.mode !== 'demo' });
  }));

  router.post('/signin', rateLimit('default'), validate(signInSchema), handler(async (req, res) => {
    if (auth.kind !== 'local') {
      throw badRequest('This deployment signs in through its identity provider. Complete the hosted flow and send the token as a bearer header.');
    }
    const input = body<import('zod').infer<typeof signInSchema>>(req);
    const credential = await repos.getCredential(input.email);
    // The same message either way, so this endpoint cannot enumerate accounts.
    const invalid = unauthorized('That email and password do not match.');
    if (!credential) throw invalid;
    if (!(await verifyPassword(input.password, credential.passwordHash, credential.salt))) throw invalid;

    const profile = await repos.getUser(credential.userId);
    if (!profile) throw invalid;

    const session = await setSession(res, { userId: profile.userId, email: profile.email, role: profile.role });
    res.json({ profile, session });
  }));

  router.post('/verify', validate(verifySchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof verifySchema>>(req);
    const credential = await repos.getCredential(input.email);
    if (!credential || credential.verificationCode !== input.code) throw badRequest('That verification code is not correct.');
    await repos.saveCredential({ ...credential, verified: true, verificationCode: undefined });
    const profile = await repos.getUser(credential.userId);
    if (profile) await repos.saveUser({ ...profile, emailVerified: true, updatedAt: new Date().toISOString() });
    res.json({ verified: true });
  }));

  router.post('/forgot-password', rateLimit('default'), validate(forgotPasswordSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof forgotPasswordSchema>>(req);
    const credential = await repos.getCredential(input.email);
    if (credential) {
      const resetCode = crypto.randomInt(100000, 999999).toString();
      await repos.saveCredential({ ...credential, resetCode });
      logger.info('password reset requested', {
        userId: credential.userId,
        resetCode: config.mode === 'demo' ? resetCode : '[sent]',
      });
    }
    // Always the same answer, so this does not reveal whether an account exists.
    res.json({ sent: true, note: config.mode === 'demo' ? 'Demo mode cannot send email. The reset code is in the API log.' : undefined });
  }));

  router.post('/reset-password', rateLimit('default'), validate(resetPasswordSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof resetPasswordSchema>>(req);
    const credential = await repos.getCredential(input.email);
    if (!credential || !credential.resetCode || credential.resetCode !== input.code) {
      throw badRequest('That reset code is not correct or has expired.');
    }
    const { hash, salt } = await hashPassword(input.password);
    await repos.saveCredential({ ...credential, passwordHash: hash, salt, resetCode: undefined });
    res.json({ reset: true });
  }));

  router.post('/signout', handler(async (_req, res) => {
    res.clearCookie('edfirst_session', { path: '/' });
    res.json({ signedOut: true });
  }));

  router.get('/me', requireAuth, handler(async (req, res) => {
    const profile = await repos.getUser(req.principal!.userId);
    if (!profile) throw notFound('Your profile could not be loaded.');
    const [streak, achievements, points] = await Promise.all([
      repos.getStreak(profile.userId),
      repos.listAchievements(profile.userId),
      pointsTotal(profile.userId),
    ]);
    res.json({ profile, streak, achievements, points });
  }));

  router.post('/onboarding', requireAuth, validate(onboardingSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof onboardingSchema>>(req);
    const profile = await repos.getUser(req.principal!.userId);
    if (!profile) throw notFound('Your profile could not be loaded.');

    const next: UserProfile = { ...profile, ...input, updatedAt: new Date().toISOString() };
    await repos.saveUser(next);
    res.json({ profile: next });
  }));

  router.patch('/profile', requireAuth, validate(profileUpdateSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof profileUpdateSchema>>(req);
    const profile = await repos.getUser(req.principal!.userId);
    if (!profile) throw notFound('Your profile could not be loaded.');
    const next: UserProfile = { ...profile, ...input, updatedAt: new Date().toISOString() };
    await repos.saveUser(next);
    res.json({ profile: next });
  }));

  /** Daily check-in. Worth points, but never counts as learning for a streak. */
  router.post('/check-in', requireAuth, handler(async (req, res) => {
    const profile = await repos.getUser(req.principal!.userId);
    if (!profile) throw notFound('Your profile could not be loaded.');
    const points = await award(profile, { rule: 'daily_checkin' });
    res.json({ points, alreadyCheckedIn: points === 0, total: await pointsTotal(profile.userId) });
  }));

  /* ---------------------------------------------------------- wallet */

  /** Issues the nonce the wallet must sign to prove control of the address. */
  router.post('/wallet/nonce', requireAuth, handler(async (req, res) => {
    const nonce = crypto.randomBytes(16).toString('hex');
    await repos.setWalletNonce(req.principal!.userId, nonce);
    res.json({
      nonce,
      message: walletMessage(nonce),
      expiresInSec: 600,
    });
  }));

  /**
   * Verifies the signature locally and links the wallet. The address is never
   * trusted on the client's word — it is recovered from the signature.
   */
  router.post('/wallet/link', requireAuth, validate(walletLinkSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof walletLinkSchema>>(req);
    const expected = await repos.getWalletNonce(req.principal!.userId);
    if (!expected || expected !== input.nonce) throw badRequest('That link request has expired. Request a new one.');

    const ok = await providers().chain.verifyWalletSignature({
      address: input.address, message: walletMessage(input.nonce), signature: input.signature,
    });
    if (!ok) throw badRequest('That signature does not prove control of this address.');

    const profile = await repos.getUser(req.principal!.userId);
    if (!profile) throw notFound('Your profile could not be loaded.');

    await repos.clearWalletNonce(profile.userId);
    const next: UserProfile = {
      ...profile,
      walletAddress: input.address.toLowerCase(),
      walletVerifiedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await repos.saveUser(next);
    logger.info('wallet linked', { userId: profile.userId });
    res.json({ profile: next, checksumAddress: toChecksumAddress(input.address) });
  }));

  router.delete('/wallet', requireAuth, handler(async (req, res) => {
    const profile = await repos.getUser(req.principal!.userId);
    if (!profile) throw notFound('Your profile could not be loaded.');
    const next: UserProfile = {
      ...profile, walletAddress: undefined, walletVerifiedAt: undefined,
      updatedAt: new Date().toISOString(),
    };
    await repos.saveUser(next);
    res.json({ profile: next });
  }));

  return router;
}

export const walletMessage = (nonce: string): string =>
  `EdFirst wants to link this wallet to your learning account.\n\nThis signature proves you control the address. It costs nothing and authorises no transfer.\n\nNonce: ${nonce}`;
