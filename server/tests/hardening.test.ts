import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { hashApiToken } from '../src/lib/auth.js';
import { env } from '../src/lib/env.js';
import { prisma } from '../src/lib/prisma.js';
import { newAgent, registerUser, resetDatabase } from './helpers.js';

interface CapturedEmail {
  from: string;
  to: string[];
  subject: string;
  html: string;
  text: string;
}

function mockResend() {
  const messages: CapturedEmail[] = [];
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url !== 'https://api.resend.com/emails') throw new Error(`Unexpected fetch: ${url}`);
    messages.push(JSON.parse(String(init?.body)) as CapturedEmail);
    return new Response(JSON.stringify({ id: 'email_test' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, messages };
}

function extractToken(email: CapturedEmail, path: '/verify-email' | '/reset-password'): string {
  const marker = `${path}?token=`;
  const index = email.text.indexOf(marker);
  if (index === -1) return '';
  return email.text.slice(index + marker.length).split(/\s/)[0] ?? '';
}

describe('production hardening', () => {
  beforeEach(async () => {
    env.RATE_LIMIT_ENABLED = false;
    env.RESEND_API_KEY = undefined;
    env.EMAIL_FROM = undefined;
    await resetDatabase();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    env.RATE_LIMIT_ENABLED = false;
    env.RESEND_API_KEY = undefined;
    env.EMAIL_FROM = undefined;
    env.RATE_LIMIT_LOGIN_MAX = 20;
    env.RATE_LIMIT_MCP_MAX = 120;
  });

  it('sets security headers on API responses and hides x-powered-by', async () => {
    const res = await newAgent().get('/api/health').expect(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['referrer-policy']).toBeTruthy();
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('rate limits login attempts with 429 and Retry-After', async () => {
    env.RATE_LIMIT_ENABLED = true;
    env.RATE_LIMIT_LOGIN_MAX = 2;
    const agent = newAgent();

    const first = await agent
      .post('/api/auth/login')
      .send({ email: 'nobody1@example.com', password: 'wrong-password' })
      .expect(401);
    expect(first.headers['x-ratelimit-limit']).toBe('2');
    expect(first.headers['x-ratelimit-remaining']).toBe('1');
    expect(first.headers['x-ratelimit-reset']).toBeTruthy();

    await agent
      .post('/api/auth/login')
      .send({ email: 'nobody2@example.com', password: 'wrong-password' })
      .expect(401);

    const blocked = await agent
      .post('/api/auth/login')
      .send({ email: 'nobody3@example.com', password: 'wrong-password' })
      .expect(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(blocked.headers['x-ratelimit-remaining']).toBe('0');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);

    const stored = await prisma.rateLimitBucket.findMany();
    expect(stored.length).toBeGreaterThan(0);
    // Only hashed bucket keys are stored, never raw emails or IPs.
    expect(JSON.stringify(stored)).not.toContain('nobody3@example.com');
  });

  it('rate limits hosted MCP requests per agent token', async () => {
    env.RATE_LIMIT_ENABLED = true;
    env.RATE_LIMIT_MCP_MAX = 1;
    const token = 'agent-mcp-rate-limit-token-1234567890';
    await prisma.user.create({
      data: {
        email: 'mcp-rate-agent@example.com',
        name: 'MCP Rate Agent',
        kind: 'AGENT',
        apiTokenHash: hashApiToken(token),
      },
    });

    const body = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
    const first = await newAgent()
      .post('/mcp')
      .set('Authorization', `Bearer ${token}`)
      .set('Accept', 'application/json, text/event-stream')
      .send(body);
    expect(first.status).toBe(200);

    const second = await newAgent()
      .post('/mcp')
      .set('Authorization', `Bearer ${token}`)
      .set('Accept', 'application/json, text/event-stream')
      .send(body);
    expect(second.status).toBe(429);
    expect(second.body.error.code).toBe('RATE_LIMITED');
    expect(second.headers['retry-after']).toBeTruthy();
  });

  it('sends a verification email on registration and verifies the address once', async () => {
    env.RESEND_API_KEY = 're_test_key';
    env.EMAIL_FROM = 'AgentBoard <no-reply@example.com>';
    const { messages } = mockResend();

    const agent = newAgent();
    await agent
      .post('/api/auth/register')
      .send({ email: 'verify@example.com', name: 'Verify Me', password: 'password123' })
      .expect(201);

    expect(messages).toHaveLength(1);
    expect(messages[0]?.to).toEqual(['verify@example.com']);
    expect(messages[0]?.subject).toContain('Verify');
    const token = extractToken(messages[0]!, '/verify-email');
    expect(token).toMatch(/^[A-Za-z0-9_-]{20,}$/);

    // Only the hash is stored, never the plaintext token.
    const storedTokens = await prisma.emailToken.findMany();
    expect(storedTokens).toHaveLength(1);
    expect(storedTokens[0]?.tokenHash).not.toBe(token);

    const before = await prisma.user.findUniqueOrThrow({
      where: { email: 'verify@example.com' },
      select: { emailVerified: true },
    });
    expect(before.emailVerified).toBe(false);

    const providers = await newAgent().get('/api/auth/providers').expect(200);
    expect(providers.body.features).toEqual({ passwordReset: true, emailVerification: true });

    await newAgent().post('/api/auth/verify-email').send({ token }).expect(200);
    const after = await prisma.user.findUniqueOrThrow({
      where: { email: 'verify@example.com' },
      select: { emailVerified: true },
    });
    expect(after.emailVerified).toBe(true);

    // Single-use token.
    const replay = await newAgent().post('/api/auth/verify-email').send({ token }).expect(400);
    expect(replay.body.error.code).toBe('INVALID_VERIFICATION_TOKEN');
  });

  it('resets a password, revokes old sessions, verifies the email and never enumerates accounts', async () => {
    env.RESEND_API_KEY = 're_test_key';
    env.EMAIL_FROM = 'AgentBoard <no-reply@example.com>';
    const { messages } = mockResend();

    const agent = newAgent();
    await registerUser(agent, { email: 'reset@example.com', password: 'oldpassword123' });
    messages.length = 0; // drop the registration verification email

    const login = await agent
      .post('/api/auth/login')
      .send({ email: 'reset@example.com', password: 'oldpassword123' })
      .expect(200);
    const oldCookie = (login.headers['set-cookie']?.[0] ?? '').split(';')[0] ?? '';
    await newAgent().get('/api/boards').set('Cookie', oldCookie).expect(200);

    const forgot = await newAgent()
      .post('/api/auth/forgot-password')
      .send({ email: 'reset@example.com' })
      .expect(202);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.to).toEqual(['reset@example.com']);
    expect(messages[0]?.subject).toContain('Reset');
    const resetToken = extractToken(messages[0]!, '/reset-password');
    expect(resetToken).toMatch(/^[A-Za-z0-9_-]{20,}$/);

    // Unknown emails get the exact same response and send no email.
    messages.length = 0;
    const unknown = await newAgent()
      .post('/api/auth/forgot-password')
      .send({ email: 'nobody@example.com' })
      .expect(202);
    expect(unknown.body.message).toBe(forgot.body.message);
    expect(messages).toHaveLength(0);

    const reset = await newAgent()
      .post('/api/auth/reset-password')
      .send({ token: resetToken, password: 'newpassword456' })
      .expect(200);
    expect(reset.body.status).toBe('ok');

    // Old password fails, new password works.
    await newAgent()
      .post('/api/auth/login')
      .send({ email: 'reset@example.com', password: 'oldpassword123' })
      .expect(401);
    await newAgent()
      .post('/api/auth/login')
      .send({ email: 'reset@example.com', password: 'newpassword456' })
      .expect(200);

    // Every session minted before the reset is revoked server-side.
    await newAgent().get('/api/boards').set('Cookie', oldCookie).expect(401);

    const stored = await prisma.user.findUniqueOrThrow({
      where: { email: 'reset@example.com' },
      select: { emailVerified: true, sessionVersion: true },
    });
    expect(stored).toEqual({ emailVerified: true, sessionVersion: 1 });

    // Reset links are single-use.
    const replay = await newAgent()
      .post('/api/auth/reset-password')
      .send({ token: resetToken, password: 'anotherpassword789' })
      .expect(400);
    expect(replay.body.error.code).toBe('INVALID_RESET_TOKEN');
  });

  it('hides reset features and rejects reset requests when email delivery is not configured', async () => {
    const providers = await newAgent().get('/api/auth/providers').expect(200);
    expect(providers.body.features).toEqual({ passwordReset: false, emailVerification: false });

    const res = await newAgent()
      .post('/api/auth/forgot-password')
      .send({ email: 'someone@example.com' })
      .expect(503);
    expect(res.body.error.code).toBe('EMAIL_NOT_CONFIGURED');
  });
});
