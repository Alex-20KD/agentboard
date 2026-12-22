import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../src/lib/env.js';
import { prisma } from '../src/lib/prisma.js';
import { newAgent, resetDatabase } from './helpers.js';

type TestAgent = ReturnType<typeof newAgent>;

const GITHUB_USER = {
  id: 424242,
  login: 'octocat',
  name: 'Octo Cat',
};

interface GitHubMockOptions {
  email?: string;
  verified?: boolean;
  primary?: boolean;
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function mockGitHubFetch(options: GitHubMockOptions = {}) {
  const email = options.email ?? 'octo@example.com';
  const verified = options.verified ?? true;
  const primary = options.primary ?? true;

  return vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
    const url = String(input);

    if (url === 'https://github.com/login/oauth/access_token') {
      return jsonResponse({ access_token: 'github-access-token' });
    }
    if (url === 'https://api.github.com/user') {
      return jsonResponse(GITHUB_USER);
    }
    if (url === 'https://api.github.com/user/emails') {
      const emails = verified
        ? [
            { email: 'other@example.com', primary: false, verified: true },
            { email, primary, verified },
          ]
        : [{ email, primary, verified }];
      return jsonResponse(emails);
    }

    throw new Error(`Unexpected fetch: ${url}`);
  });
}

function mockGoogleFetch(options: { verified?: boolean } = {}) {
  const verified = options.verified ?? true;

  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input);

    if (url === 'https://oauth2.googleapis.com/token') {
      return jsonResponse({ access_token: 'google-access-token' });
    }
    if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
      return jsonResponse({
        sub: 'google-user-123',
        email: 'ada@example.com',
        email_verified: verified,
        name: 'Ada Lovelace',
      });
    }

    throw new Error(`Unexpected fetch: ${url}`);
  });
}

async function beginOAuth(agent: TestAgent, provider: 'github' | 'google') {
  const res = await agent.get(`/api/auth/${provider}`).expect(302);
  const location = new URL(res.headers.location);
  const state = location.searchParams.get('state');
  expect(state).toBeTruthy();
  return { location, state: state as string };
}

async function authorize(
  agent: TestAgent,
  provider: 'github' | 'google',
  state: string,
  code = 'test-code',
) {
  return agent.get(`/api/auth/${provider}/callback`).query({ code, state }).expect(302);
}

describe('oauth', () => {
  beforeEach(resetDatabase);
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lists only configured providers', async () => {
    const res = await newAgent().get('/api/auth/providers').expect(200);
    expect(res.body.providers).toEqual([
      { id: 'github', label: 'GitHub' },
      { id: 'google', label: 'Google' },
    ]);
  });

  it('hides a provider whose credentials are incomplete', async () => {
    const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } = env;
    env.GOOGLE_CLIENT_ID = undefined;
    env.GOOGLE_CLIENT_SECRET = undefined;
    try {
      const res = await newAgent().get('/api/auth/providers').expect(200);
      expect(res.body.providers).toEqual([{ id: 'github', label: 'GitHub' }]);

      const redirect = await newAgent().get('/api/auth/google').expect(302);
      expect(redirect.headers.location).toBe(
        'http://localhost:5173/login?error=OAUTH_NOT_CONFIGURED',
      );
    } finally {
      env.GOOGLE_CLIENT_ID = GOOGLE_CLIENT_ID;
      env.GOOGLE_CLIENT_SECRET = GOOGLE_CLIENT_SECRET;
    }
  });

  it('rejects unknown providers', async () => {
    const res = await newAgent().get('/api/auth/gitlab').expect(404);
    expect(res.body.error.code).toBe('OAUTH_PROVIDER_UNKNOWN');
  });

  it('redirects to GitHub with state and the callback URL', async () => {
    const agent = newAgent();
    const { location, state } = await beginOAuth(agent, 'github');

    expect(location.origin).toBe('https://github.com');
    expect(location.pathname).toBe('/login/oauth/authorize');
    expect(location.searchParams.get('client_id')).toBe('test-github-client-id');
    expect(location.searchParams.get('redirect_uri')).toBe(
      'http://localhost:5173/api/auth/github/callback',
    );
    expect(location.searchParams.get('scope')).toBe('read:user user:email');

    const callback = await authorize(agent, 'github', `${state}tampered`);
    expect(callback.headers.location).toBe(
      'http://localhost:5173/login?error=OAUTH_INVALID_STATE',
    );
  });

  it('exchanges the GitHub code with form-encoded credentials', async () => {
    const fetchMock = mockGitHubFetch();
    vi.stubGlobal('fetch', fetchMock);

    const agent = newAgent();
    const { state } = await beginOAuth(agent, 'github');
    await authorize(agent, 'github', state, 'one-time-code');

    const tokenCall = fetchMock.mock.calls.find(
      ([url]) => String(url) === 'https://github.com/login/oauth/access_token',
    );
    expect(tokenCall).toBeTruthy();
    const init = tokenCall![1]!;
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe(
      'application/x-www-form-urlencoded',
    );
    const params = new URLSearchParams(String(init.body));
    expect(params.get('client_id')).toBe('test-github-client-id');
    expect(params.get('client_secret')).toBe('test-github-client-secret');
    expect(params.get('code')).toBe('one-time-code');
    expect(params.get('redirect_uri')).toBe('http://localhost:5173/api/auth/github/callback');
  });

  it('signs up a new human from a verified GitHub email', async () => {
    const fetchMock = mockGitHubFetch();
    vi.stubGlobal('fetch', fetchMock);

    const agent = newAgent();
    const { state } = await beginOAuth(agent, 'github');
    const res = await authorize(agent, 'github', state);
    expect(res.headers.location).toBe('http://localhost:5173/');
    expect(res.headers['set-cookie']?.join(';')).toContain('agentboard_session=');

    const me = await agent.get('/api/auth/me').expect(200);
    expect(me.body.user).toMatchObject({
      email: 'octo@example.com',
      name: 'Octo Cat',
      kind: 'HUMAN',
    });

    const stored = await prisma.user.findUniqueOrThrow({
      where: { email: 'octo@example.com' },
      select: { githubId: true, googleId: true, passwordHash: true, emailVerified: true },
    });
    expect(stored).toEqual({
      githubId: String(GITHUB_USER.id),
      googleId: null,
      passwordHash: null,
      emailVerified: true,
    });

    // A second sign-in reuses the linked account instead of creating a duplicate.
    const again = await beginOAuth(agent, 'github');
    await authorize(agent, 'github', again.state);
    expect(await prisma.user.count()).toBe(1);
  });

  it('does not auto-link GitHub into an unverified password account (pre-hijack guard)', async () => {
    const agent = newAgent();
    const register = await agent
      .post('/api/auth/register')
      .send({ email: 'octo@example.com', name: 'Existing Human', password: 'password123' })
      .expect(201);

    vi.stubGlobal('fetch', mockGitHubFetch());

    const { state } = await beginOAuth(agent, 'github');
    const res = await authorize(agent, 'github', state);

    expect(res.headers.location).toBe(
      'http://localhost:5173/login?error=OAUTH_ACCOUNT_LINK_REQUIRED',
    );
    expect(res.headers['set-cookie']?.join(';') ?? '').not.toContain('agentboard_session=');

    const users = await prisma.user.findMany({
      select: { id: true, name: true, githubId: true, emailVerified: true },
    });
    expect(users).toEqual([
      { id: register.body.user.id, name: 'Existing Human', githubId: null, emailVerified: false },
    ]);

    // The legitimate password owner can still sign in with their password.
    await agent.post('/api/auth/logout').expect(204);
    await agent
      .post('/api/auth/login')
      .send({ email: 'octo@example.com', password: 'password123' })
      .expect(200);
  });

  it('links GitHub once the password account has verified ownership of the email', async () => {
    const agent = newAgent();
    const register = await agent
      .post('/api/auth/register')
      .send({ email: 'octo@example.com', name: 'Existing Human', password: 'password123' })
      .expect(201);

    await prisma.user.update({
      where: { id: register.body.user.id },
      data: { emailVerified: true },
    });

    vi.stubGlobal('fetch', mockGitHubFetch());

    // The existing session stays valid during OAuth linking, which is fine;
    // sign in from a fresh browser to verify the result of the callback.
    const fresh = newAgent();
    const { state } = await beginOAuth(fresh, 'github');
    const res = await authorize(fresh, 'github', state);
    expect(res.headers.location).toBe('http://localhost:5173/');

    const users = await prisma.user.findMany({
      select: { id: true, name: true, githubId: true, emailVerified: true },
    });
    expect(users).toEqual([
      {
        id: register.body.user.id,
        name: 'Existing Human',
        githubId: String(GITHUB_USER.id),
        emailVerified: true,
      },
    ]);

    // The same account can still sign in with its password.
    const me = await fresh.get('/api/auth/me').expect(200);
    expect(me.body.user.id).toBe(register.body.user.id);
  });

  it('rejects GitHub accounts without a verified email', async () => {
    vi.stubGlobal('fetch', mockGitHubFetch({ verified: false }));

    const agent = newAgent();
    const { state } = await beginOAuth(agent, 'github');
    const res = await authorize(agent, 'github', state);

    expect(res.headers.location).toBe(
      'http://localhost:5173/login?error=OAUTH_EMAIL_UNVERIFIED',
    );
    expect(await prisma.user.count()).toBe(0);
  });

  it('does not link an agent account by email', async () => {
    await prisma.user.create({
      data: {
        email: 'octo@example.com',
        name: 'Agent',
        kind: 'AGENT',
        apiTokenHash: 'hash-not-used',
      },
    });
    vi.stubGlobal('fetch', mockGitHubFetch());

    const agent = newAgent();
    const { state } = await beginOAuth(agent, 'github');
    const res = await authorize(agent, 'github', state);

    expect(res.headers.location).toBe(
      'http://localhost:5173/login?error=OAUTH_EMAIL_CONFLICT',
    );
    const stored = await prisma.user.findUniqueOrThrow({
      where: { email: 'octo@example.com' },
      select: { githubId: true, kind: true },
    });
    expect(stored).toEqual({ githubId: null, kind: 'AGENT' });
  });

  it('signs up a new human from a verified Google account', async () => {
    vi.stubGlobal('fetch', mockGoogleFetch());

    const agent = newAgent();
    const { location, state } = await beginOAuth(agent, 'google');
    expect(location.origin).toBe('https://accounts.google.com');
    expect(location.searchParams.get('redirect_uri')).toBe(
      'http://localhost:5173/api/auth/google/callback',
    );

    const res = await authorize(agent, 'google', state);
    expect(res.headers.location).toBe('http://localhost:5173/');

    const me = await agent.get('/api/auth/me').expect(200);
    expect(me.body.user).toMatchObject({
      email: 'ada@example.com',
      name: 'Ada Lovelace',
      kind: 'HUMAN',
    });

    const stored = await prisma.user.findUniqueOrThrow({
      where: { email: 'ada@example.com' },
      select: { googleId: true, githubId: true },
    });
    expect(stored).toEqual({ googleId: 'google-user-123', githubId: null });
  });

  it('rejects a Google account without a verified email', async () => {
    vi.stubGlobal('fetch', mockGoogleFetch({ verified: false }));

    const agent = newAgent();
    const { state } = await beginOAuth(agent, 'google');
    const res = await authorize(agent, 'google', state);

    expect(res.headers.location).toBe(
      'http://localhost:5173/login?error=OAUTH_EMAIL_UNVERIFIED',
    );
    expect(await prisma.user.count()).toBe(0);
  });

  it('handles provider denial and token failures', async () => {
    const agent = newAgent();
    const { state } = await beginOAuth(agent, 'github');

    const denied = await agent
      .get('/api/auth/github/callback')
      .query({ error: 'access_denied', state })
      .expect(302);
    expect(denied.headers.location).toBe('http://localhost:5173/login?error=OAUTH_DENIED');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: 'bad_verification_code' })),
    );
    const { state: freshState } = await beginOAuth(agent, 'github');
    const failed = await authorize(agent, 'github', freshState);
    expect(failed.headers.location).toBe(
      'http://localhost:5173/login?error=OAUTH_TOKEN_EXCHANGE_FAILED',
    );
  });
});
