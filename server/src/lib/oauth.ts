import { randomBytes, timingSafeEqual } from 'node:crypto';

import type { CookieOptions, Request, Response } from 'express';

import { createSessionToken, publicUserSelect, SESSION_COOKIE, sessionCookieOptions } from './auth.js';
import { env } from './env.js';
import { AppError } from './errors.js';
import { prisma } from './prisma.js';

export type OAuthProvider = 'github' | 'google';

export interface ProviderSummary {
  id: OAuthProvider;
  label: string;
}

interface ProviderConfig extends ProviderSummary {
  clientId: string;
  clientSecret: string;
  authorizeUrl: string;
  tokenUrl: string;
  scope: string;
}

export interface OAuthProfile {
  provider: OAuthProvider;
  providerId: string;
  email: string;
  emailVerified: boolean;
  name: string;
}

const STATE_COOKIE_PREFIX = 'agentboard_oauth_state_';
const STATE_TTL_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;

const PROVIDERS: Record<OAuthProvider, Omit<ProviderConfig, 'clientId' | 'clientSecret'>> = {
  github: {
    id: 'github',
    label: 'GitHub',
    authorizeUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    scope: 'read:user user:email',
  },
  google: {
    id: 'google',
    label: 'Google',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile',
  },
};

export function parseProvider(value: string): OAuthProvider | null {
  return value === 'github' || value === 'google' ? value : null;
}

export function getProvider(id: OAuthProvider): ProviderConfig | null {
  const credentials =
    id === 'github'
      ? { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET }
      : { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET };

  if (!credentials.clientId || !credentials.clientSecret) return null;
  return {
    ...PROVIDERS[id],
    clientId: credentials.clientId,
    clientSecret: credentials.clientSecret,
  };
}

export function configuredProviders(): ProviderSummary[] {
  const ids: OAuthProvider[] = ['github', 'google'];
  return ids.flatMap((id) => {
    const provider = getProvider(id);
    return provider ? [{ id: provider.id, label: provider.label }] : [];
  });
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

export function callbackUrl(id: OAuthProvider): string {
  const base = stripTrailingSlash(env.OAUTH_CALLBACK_BASE_URL ?? env.CLIENT_ORIGIN);
  return `${base}/api/auth/${id}/callback`;
}

export function redirectToApp(res: Response, path: string): void {
  res.redirect(302, `${stripTrailingSlash(env.CLIENT_ORIGIN)}${path}`);
}

export function redirectWithError(res: Response, code: string): void {
  redirectToApp(res, `/login?error=${encodeURIComponent(code)}`);
}

export function buildAuthorizeUrl(provider: ProviderConfig, state: string): string {
  const url = new URL(provider.authorizeUrl);
  url.searchParams.set('client_id', provider.clientId);
  url.searchParams.set('redirect_uri', callbackUrl(provider.id));
  url.searchParams.set('scope', provider.scope);
  url.searchParams.set('state', state);
  url.searchParams.set('response_type', 'code');

  if (provider.id === 'google') {
    url.searchParams.set('access_type', 'online');
    url.searchParams.set('prompt', 'select_account');
  } else {
    url.searchParams.set('allow_signup', 'true');
  }

  return url.toString();
}

export function createState(): string {
  return randomBytes(24).toString('base64url');
}

export function stateCookieName(id: OAuthProvider): string {
  return `${STATE_COOKIE_PREFIX}${id}`;
}

export function stateCookieOptions(id: OAuthProvider): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    path: `/api/auth/${id}`,
    maxAge: STATE_TTL_MS,
  };
}

export function clearStateCookie(res: Response, id: OAuthProvider): void {
  const { maxAge: _maxAge, ...options } = stateCookieOptions(id);
  res.clearCookie(stateCookieName(id), options);
}

export function isValidState(received: string, expected: string | undefined): boolean {
  if (!expected) return false;
  const receivedBuffer = Buffer.from(received);
  const expectedBuffer = Buffer.from(expected);
  if (receivedBuffer.length !== expectedBuffer.length) return false;
  return timingSafeEqual(receivedBuffer, expectedBuffer);
}

async function fetchJson<T>(url: string, init: RequestInit): Promise<T> {
  let response: Awaited<ReturnType<typeof fetch>>;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch {
    throw new AppError(502, 'OAUTH_PROVIDER_UNAVAILABLE', 'Could not reach the OAuth provider');
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    const endpoint = new URL(url);
    console.error(
      `OAuth provider request failed: ${endpoint.origin}${endpoint.pathname} -> ${response.status} ${detail.replace(/\s+/g, ' ').slice(0, 300)}`,
    );
    throw new AppError(502, 'OAUTH_PROVIDER_ERROR', 'The OAuth provider rejected the request');
  }

  return (await response.json()) as T;
}

export async function exchangeCode(provider: ProviderConfig, code: string): Promise<string> {
  const redirectUri = callbackUrl(provider.id);
  const params = new URLSearchParams({
    client_id: provider.clientId,
    client_secret: provider.clientSecret,
    code,
    redirect_uri: redirectUri,
  });
  if (provider.id === 'google') params.set('grant_type', 'authorization_code');

  const tokenResponse = await fetchJson<{
    access_token?: string;
    error?: string;
    error_description?: string;
  }>(provider.tokenUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'AgentBoard',
    },
    body: params.toString(),
  });

  if (!tokenResponse.access_token) {
    console.error(
      `OAuth token exchange returned no access token (${provider.id}): ${tokenResponse.error ?? 'unknown'} ${tokenResponse.error_description ?? ''}`.trim(),
    );
    throw new AppError(502, 'OAUTH_TOKEN_EXCHANGE_FAILED', 'The OAuth provider did not return an access token');
  }

  return tokenResponse.access_token;
}

interface GitHubUser {
  id: number;
  login: string;
  name: string | null;
}

interface GitHubEmail {
  email: string;
  primary: boolean;
  verified: boolean;
}

interface GoogleUserInfo {
  sub: string;
  email: string;
  email_verified: boolean;
  name?: string;
}

export async function fetchProfile(
  provider: ProviderConfig,
  accessToken: string,
): Promise<OAuthProfile> {
  if (provider.id === 'github') {
    const headers = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${accessToken}`,
      'User-Agent': 'AgentBoard',
    };

    const [user, emails] = await Promise.all([
      fetchJson<GitHubUser>('https://api.github.com/user', { headers }),
      fetchJson<GitHubEmail[]>('https://api.github.com/user/emails', { headers }),
    ]);

    const verified = emails.find((entry) => entry.primary && entry.verified) ?? emails.find((entry) => entry.verified);

    return {
      provider: 'github',
      providerId: String(user.id),
      email: (verified?.email ?? '').trim().toLowerCase(),
      emailVerified: Boolean(verified),
      name: (user.name ?? user.login).trim().slice(0, 80),
    };
  }

  const info = await fetchJson<GoogleUserInfo>('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  return {
    provider: 'google',
    providerId: info.sub,
    email: (info.email ?? '').trim().toLowerCase(),
    emailVerified: info.email_verified === true,
    name: (info.name ?? info.email?.split('@')[0] ?? 'AgentBoard user').trim().slice(0, 80),
  };
}

type SessionUser = {
  id: string;
  email: string;
  name: string;
  kind: 'HUMAN' | 'AGENT';
  createdAt: Date;
  emailVerified: boolean;
  sessionVersion: number;
};

const oauthUserSelect = {
  ...publicUserSelect,
  emailVerified: true,
  sessionVersion: true,
} as const;

type OAuthUserRecord = SessionUser & { passwordHash?: string | null };

function stripPasswordHash(user: OAuthUserRecord): SessionUser {
  const { passwordHash: _passwordHash, ...rest } = user;
  return rest;
}

function accountLinkRequiredError(): AppError {
  return new AppError(
    409,
    'OAUTH_ACCOUNT_LINK_REQUIRED',
    'An account with this email already exists. Sign in with your email and password instead.',
  );
}

/**
 * Finds or creates the local account for a verified OAuth identity.
 *
 * Security: a verified provider email is only auto-linked to an existing human
 * account when that account has already proven ownership of the email (via
 * OAuth, email verification or password reset) or has no password at all.
 * Auto-linking into an unverified password account would let someone register
 * a victim's email with a password first and keep access after the victim uses
 * "Continue with Google/GitHub" (pre-hijacking). Agent accounts are never
 * linked because they own API tokens, not interactive logins.
 */
export async function resolveOAuthUser(profile: OAuthProfile): Promise<SessionUser> {
  const providerField = profile.provider === 'github' ? 'githubId' : 'googleId';

  const linked = await prisma.user.findFirst({
    where: { [providerField]: profile.providerId },
    select: oauthUserSelect,
  });
  if (linked) return linked;

  if (!profile.emailVerified || !profile.email) {
    throw new AppError(403, 'OAUTH_EMAIL_UNVERIFIED', 'The provider did not share a verified email address');
  }

  try {
    const existing = await prisma.user.findUnique({
      where: { email: profile.email },
      select: { ...oauthUserSelect, passwordHash: true },
    });

    if (existing) {
      if (existing.kind === 'AGENT') {
        throw new AppError(
          409,
          'OAUTH_EMAIL_CONFLICT',
          'That email belongs to an agent account. Use a different email or sign in with your password.',
        );
      }

      if (!existing.emailVerified && existing.passwordHash) {
        throw accountLinkRequiredError();
      }

      return await prisma.user.update({
        where: { id: existing.id },
        data: {
          [providerField]: profile.providerId,
          emailVerified: true,
          name: existing.name.trim() ? existing.name : profile.name,
        },
        select: oauthUserSelect,
      });
    }

    return await prisma.user.create({
      data: {
        email: profile.email,
        name: profile.name,
        kind: 'HUMAN',
        emailVerified: true,
        [providerField]: profile.providerId,
      },
      select: oauthUserSelect,
    });
  } catch (err) {
    // A concurrent request may have linked the same identity or created the
    // same email between our lookup and write. Resolve to the winner, applying
    // the same safe-linking rule.
    if ((err as { code?: string }).code === 'P2002') {
      const winner = await prisma.user.findFirst({
        where: {
          OR: [{ [providerField]: profile.providerId }, { email: profile.email }],
        },
        select: { ...oauthUserSelect, passwordHash: true, githubId: true, googleId: true },
      });
      if (winner) {
        if (winner[providerField] === profile.providerId) return stripPasswordHash(winner);
        if (winner.kind === 'AGENT') {
          throw new AppError(
            409,
            'OAUTH_EMAIL_CONFLICT',
            'That email belongs to an agent account. Use a different email or sign in with your password.',
          );
        }
        if (!winner.emailVerified && winner.passwordHash) {
          throw accountLinkRequiredError();
        }
        const updated = await prisma.user.update({
          where: { id: winner.id },
          data: { [providerField]: profile.providerId, emailVerified: true },
          select: oauthUserSelect,
        });
        return updated;
      }
    }
    throw err;
  }
}

export async function completeOAuthSignIn(
  req: Request,
  res: Response,
  provider: OAuthProvider,
): Promise<void> {
  const config = getProvider(provider);
  if (!config) {
    redirectWithError(res, 'OAUTH_NOT_CONFIGURED');
    return;
  }

  const code = typeof req.query.code === 'string' ? req.query.code : null;
  const state = typeof req.query.state === 'string' ? req.query.state : null;
  const providerError = typeof req.query.error === 'string' ? req.query.error : null;

  if (providerError) {
    redirectWithError(res, 'OAUTH_DENIED');
    return;
  }
  if (!code || !state) {
    redirectWithError(res, 'OAUTH_INVALID_REQUEST');
    return;
  }

  const expectedState = req.cookies?.[stateCookieName(provider)] as string | undefined;
  if (!isValidState(state, expectedState)) {
    redirectWithError(res, 'OAUTH_INVALID_STATE');
    return;
  }

  try {
    const accessToken = await exchangeCode(config, code);
    const profile = await fetchProfile(config, accessToken);
    const user = await resolveOAuthUser(profile);
    const token = await createSessionToken(user.id, user.sessionVersion);
    res.cookie(SESSION_COOKIE, token, sessionCookieOptions());
    redirectToApp(res, '/');
  } catch (err) {
    if (err instanceof AppError) {
      console.error(`OAuth sign-in failed (${provider}): ${err.code} - ${err.message}`);
      redirectWithError(res, err.code);
      return;
    }
    console.error('OAuth sign-in failed:', err);
    redirectWithError(res, 'OAUTH_FAILED');
  }
}
