import { Router } from 'express';

import {
  createSessionToken,
  hashPassword,
  publicUserSelect,
  SESSION_COOKIE,
  sessionCookieOptions,
  verifyPassword,
} from '../lib/auth.js';
import { DEMO_EMAIL } from '../lib/demo.js';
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
import { loginSchema, registerSchema } from '../lib/validation.js';

export const authRouter = Router();

authRouter.post('/register', async (req, res) => {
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

  const token = await createSessionToken(user.id);
  res.cookie(SESSION_COOKIE, token, sessionCookieOptions());
  res.status(201).json({ user });
});

authRouter.post('/login', async (req, res) => {
  const { email, password } = loginSchema.parse(req.body);

  // The local development demo account is never valid in production.
  if (env.NODE_ENV === 'production' && email === DEMO_EMAIL) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const account = await prisma.user.findUnique({
    where: { email },
    select: { ...publicUserSelect, kind: true, passwordHash: true },
  });

  if (
    !account ||
    account.kind !== 'HUMAN' ||
    !account.passwordHash ||
    !(await verifyPassword(password, account.passwordHash))
  ) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const token = await createSessionToken(account.id);
  res.cookie(SESSION_COOKIE, token, sessionCookieOptions());

  const { passwordHash: _passwordHash, ...user } = account;
  res.json({ user });
});

authRouter.post('/logout', (_req, res) => {
  const { maxAge: _maxAge, ...options } = sessionCookieOptions();
  res.clearCookie(SESSION_COOKIE, options);
  res.status(204).end();
});

// Returns the current user or null. Kept public so the web client can bootstrap
// its session without triggering a 401 in the browser console.
authRouter.get('/me', (req, res) => {
  res.json({ user: req.user ?? null });
});

// Lists the OAuth providers that have credentials configured. The web client
// uses this to hide sign-in buttons that would only fail.
authRouter.get('/providers', (_req, res) => {
  res.json({ providers: configuredProviders() });
});

authRouter.get('/:provider', (req, res) => {
  const provider = parseProvider(req.params.provider);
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

authRouter.get('/:provider/callback', async (req, res) => {
  const provider = parseProvider(req.params.provider);
  if (!provider) {
    redirectWithError(res, 'OAUTH_PROVIDER_UNKNOWN');
    return;
  }

  clearStateCookie(res, provider);
  await completeOAuthSignIn(req, res, provider);
});
