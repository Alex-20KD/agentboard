import { Router, type Request, type Response } from 'express';

import {
  createSessionToken,
  hashPassword,
  publicUserSelect,
  revokeUserSessions,
  SESSION_COOKIE,
  sessionCookieOptions,
  verifyPassword,
} from '../lib/auth.js';
import { DEMO_EMAIL } from '../lib/demo.js';
import {
  emailDeliveryConfigured,
  hashEmailToken,
  issueEmailToken,
  sendPasswordResetEmail,
  sendVerificationEmail,
} from '../lib/email.js';
import { env } from '../lib/env.js';
import { AppError } from '../lib/errors.js';
import {
  buildAuthorizeUrl,
  clearStateCookie,
  completeOAuthSignIn,
  configuredProviders,
  createState,
  getProvider,
  parseProvider,
  redirectWithError,
  stateCookieName,
  stateCookieOptions,
} from '../lib/oauth.js';
import { prisma } from '../lib/prisma.js';
import { loginAccountIdentifier, rateLimit } from '../lib/rate-limit.js';
import {
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from '../lib/validation.js';

export const authRouter = Router();

const MINUTE = 60_000;
const QUARTER_HOUR = 15 * MINUTE;
const HOUR = 60 * MINUTE;

const loginIpLimiter = rateLimit({
  scope: 'login-ip',
  windowMs: QUARTER_HOUR,
  max: () => env.RATE_LIMIT_LOGIN_MAX,
  message: 'Too many sign-in attempts. Please wait a few minutes and try again.',
});

const loginAccountLimiter = rateLimit({
  scope: 'login-account',
  windowMs: QUARTER_HOUR,
  max: 10,
  identifier: loginAccountIdentifier,
  message: 'Too many sign-in attempts for this account. Please wait a few minutes and try again.',
  emitHeaders: false,
});

const registerLimiter = rateLimit({
  scope: 'register',
  windowMs: HOUR,
  max: () => env.RATE_LIMIT_REGISTER_MAX,
  message: 'Too many account creation attempts. Please try again later.',
});

const oauthLimiter = rateLimit({
  scope: 'oauth',
  windowMs: QUARTER_HOUR,
  max: 30,
  message: 'Too many sign-in attempts. Please wait a few minutes and try again.',
});

const forgotIpLimiter = rateLimit({
  scope: 'forgot-ip',
  windowMs: HOUR,
  max: 10,
  message: 'Too many password reset requests. Please try again later.',
});

const forgotEmailLimiter = rateLimit({
  scope: 'forgot-email',
  windowMs: HOUR,
  max: 5,
  identifier: loginAccountIdentifier,
  message: 'Too many password reset requests for this account. Please try again later.',
  emitHeaders: false,
});

const emailTokenLimiter = rateLimit({
  scope: 'email-token',
  windowMs: QUARTER_HOUR,
  max: 30,
  message: 'Too many requests. Please wait a few minutes and try again.',
});

function clearSessionCookie(res: Response): void {
  const { maxAge: _maxAge, ...options } = sessionCookieOptions();
  res.clearCookie(SESSION_COOKIE, options);
}

function providerParam(req: Request): string {
  const value = req.params.provider;
  return typeof value === 'string' ? value : '';
}

authRouter.post('/register', registerLimiter, async (req, res) => {
  const { email, name, password } = registerSchema.parse(req.body);

  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) {
    throw new AppError(409, 'EMAIL_TAKEN', 'An account with that email already exists');
  }

  const passwordHash = await hashPassword(password);
  const user = await prisma.user.create({
    data: { email, name, passwordHash, kind: 'HUMAN' },
    select: publicUserSelect,
  });

  // Password accounts start unverified until the emailed link is opened or a
  // password reset proves ownership. Sending is best-effort: registration must
  // still succeed if the email provider is temporarily unavailable.
  if (emailDeliveryConfigured()) {
    try {
      const verificationToken = await issueEmailToken(user.id, 'EMAIL_VERIFICATION');
      await sendVerificationEmail(user.email, verificationToken);
    } catch (err) {
      console.error(
        'Could not send verification email:',
        err instanceof Error ? err.message : err,
      );
    }
  }

  const token = await createSessionToken(user.id, 0);
  res.cookie(SESSION_COOKIE, token, sessionCookieOptions());
  res.status(201).json({ user });
});

authRouter.post('/login', loginIpLimiter, loginAccountLimiter, async (req, res) => {
  const { email, password } = loginSchema.parse(req.body);

  // The local development demo account is never valid in production.
  if (env.NODE_ENV === 'production' && email === DEMO_EMAIL) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const account = await prisma.user.findUnique({
    where: { email },
    select: { ...publicUserSelect, kind: true, passwordHash: true, sessionVersion: true },
  });

  if (
    !account ||
    account.kind !== 'HUMAN' ||
    !account.passwordHash ||
    !(await verifyPassword(password, account.passwordHash))
  ) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const token = await createSessionToken(account.id, account.sessionVersion);
  res.cookie(SESSION_COOKIE, token, sessionCookieOptions());

  const { passwordHash: _passwordHash, sessionVersion: _sessionVersion, ...user } = account;
  res.json({ user });
});

authRouter.post('/logout', async (req, res) => {
  // Revoke every session JWT for this account on the server, not just the
  // browser cookie, so a copied cookie cannot be replayed until its 7-day TTL.
  if (req.user && req.user.kind === 'HUMAN') {
    await revokeUserSessions(req.user.id);
  }
  clearSessionCookie(res);
  res.status(204).end();
});

// Returns the current user or null. Kept public so the web client can bootstrap
// its session without triggering a 401 in the browser console.
authRouter.get('/me', (req, res) => {
  res.json({ user: req.user ?? null });
});

// Lists the OAuth providers configured and optional email features. The web
// client uses this to hide sign-in or password-reset controls that would fail.
authRouter.get('/providers', (_req, res) => {
  const emailConfigured = emailDeliveryConfigured();
  res.json({
    providers: configuredProviders(),
    features: {
      passwordReset: emailConfigured,
      emailVerification: emailConfigured,
    },
  });
});

authRouter.post('/forgot-password', forgotIpLimiter, forgotEmailLimiter, async (req, res) => {
  const { email } = forgotPasswordSchema.parse(req.body);

  if (!emailDeliveryConfigured()) {
    throw new AppError(
      503,
      'EMAIL_NOT_CONFIGURED',
      'Password reset is not available on this deployment yet.',
    );
  }

  const account = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true, kind: true, passwordHash: true },
  });

  // Always answer 202 with the same body so the endpoint cannot be used to
  // discover which emails have accounts.
  if (account && account.kind === 'HUMAN' && account.passwordHash) {
    try {
      const token = await issueEmailToken(account.id, 'PASSWORD_RESET');
      await sendPasswordResetEmail(account.email, token);
    } catch (err) {
      console.error(
        'Could not send password reset email:',
        err instanceof Error ? err.message : err,
      );
    }
  }

  res.status(202).json({
    status: 'ok',
    message: 'If an account with that email exists, a password reset link has been sent.',
  });
});

authRouter.post('/reset-password', emailTokenLimiter, async (req, res) => {
  const { token, password } = resetPasswordSchema.parse(req.body);
  const passwordHash = await hashPassword(password);
  const tokenHash = hashEmailToken(token);

  const user = await prisma.$transaction(async (tx) => {
    const record = await tx.emailToken.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        userId: true,
        type: true,
        usedAt: true,
        expiresAt: true,
        user: { select: { kind: true } },
      },
    });

    if (
      !record ||
      record.type !== 'PASSWORD_RESET' ||
      record.usedAt ||
      record.expiresAt <= new Date() ||
      record.user.kind !== 'HUMAN'
    ) {
      return null;
    }

    const now = new Date();
    const claimed = await tx.emailToken.updateMany({
      where: { id: record.id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claimed.count !== 1) return null;

    // A completed reset proves control of the email and revokes every existing
    // session for the account.
    return tx.user.update({
      where: { id: record.userId },
      data: {
        passwordHash,
        emailVerified: true,
        sessionVersion: { increment: 1 },
      },
      select: { id: true },
    });
  });

  if (!user) {
    throw new AppError(
      400,
      'INVALID_RESET_TOKEN',
      'This password reset link is invalid or has expired. Request a new one.',
    );
  }

  clearSessionCookie(res);
  res.json({ status: 'ok', message: 'Your password has been updated. You can sign in now.' });
});

authRouter.post('/verify-email', emailTokenLimiter, async (req, res) => {
  const { token } = verifyEmailSchema.parse(req.body);
  const tokenHash = hashEmailToken(token);

  const verified = await prisma.$transaction(async (tx) => {
    const record = await tx.emailToken.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        userId: true,
        type: true,
        usedAt: true,
        expiresAt: true,
        user: { select: { kind: true } },
      },
    });

    if (
      !record ||
      record.type !== 'EMAIL_VERIFICATION' ||
      record.usedAt ||
      record.expiresAt <= new Date() ||
      record.user.kind !== 'HUMAN'
    ) {
      return false;
    }

    const now = new Date();
    const claimed = await tx.emailToken.updateMany({
      where: { id: record.id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claimed.count !== 1) return false;

    await tx.user.update({
      where: { id: record.userId },
      data: { emailVerified: true },
    });
    return true;
  });

  if (!verified) {
    throw new AppError(
      400,
      'INVALID_VERIFICATION_TOKEN',
      'This verification link is invalid or has expired.',
    );
  }

  res.json({ status: 'ok', message: 'Your email address has been verified.' });
});

authRouter.get('/:provider', oauthLimiter, (req, res) => {
  const provider = parseProvider(providerParam(req));
  if (!provider) {
    throw new AppError(404, 'OAUTH_PROVIDER_UNKNOWN', 'Unknown OAuth provider');
  }

  const config = getProvider(provider);
  if (!config) {
    redirectWithError(res, 'OAUTH_NOT_CONFIGURED');
    return;
  }

  const state = createState();
  res.cookie(stateCookieName(provider), state, stateCookieOptions(provider));
  res.redirect(302, buildAuthorizeUrl(config, state));
});

authRouter.get('/:provider/callback', oauthLimiter, async (req, res) => {
  const provider = parseProvider(providerParam(req));
  if (!provider) {
    redirectWithError(res, 'OAUTH_PROVIDER_UNKNOWN');
    return;
  }

  clearStateCookie(res, provider);
  await completeOAuthSignIn(req, res, provider);
});
