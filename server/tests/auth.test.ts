import { beforeEach, describe, expect, it } from 'vitest';

import { hashApiToken } from '../src/lib/auth.js';
import { prisma } from '../src/lib/prisma.js';
import { newAgent, registerUser, resetDatabase } from './helpers.js';

describe('auth', () => {
  beforeEach(resetDatabase);

  it('registers a user, sets a session cookie and returns it from /me', async () => {
    const agent = newAgent();
    const res = await agent
      .post('/api/auth/register')
      .send({ email: '  Alice@Example.com ', name: 'Alice', password: 'password123' })
      .expect(201);

    expect(res.body.user).toMatchObject({ email: 'alice@example.com', name: 'Alice', kind: 'HUMAN' });
    expect(res.body.user).not.toHaveProperty('passwordHash');
    expect(res.headers['set-cookie']?.[0]).toContain('agentboard_session=');
    expect(res.headers['set-cookie']?.[0]).toContain('HttpOnly');

    const me = await agent.get('/api/auth/me').expect(200);
    expect(me.body.user).toMatchObject({ id: res.body.user.id, name: 'Alice' });
  });

  it('rejects duplicate emails and invalid payloads', async () => {
    const agent = newAgent();
    await registerUser(agent, { email: 'dup@example.com' });

    const dup = await agent
      .post('/api/auth/register')
      .send({ email: 'dup@example.com', name: 'Other', password: 'password123' })
      .expect(409);
    expect(dup.body.error.code).toBe('EMAIL_TAKEN');

    const weak = await agent
      .post('/api/auth/register')
      .send({ email: 'weak@example.com', name: 'Weak', password: 'short' })
      .expect(400);
    expect(weak.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('logs in and out', async () => {
    const agent = newAgent();
    const { payload } = await registerUser(agent, { email: 'bob@example.com' });
    await agent.post('/api/auth/logout').expect(204);
    const afterLogout = await agent.get('/api/auth/me').expect(200);
    expect(afterLogout.body.user).toBeNull();
    await agent.get('/api/boards').expect(401);

    await agent
      .post('/api/auth/login')
      .send({ email: 'bob@example.com', password: 'wrong-password' })
      .expect(401);

    await agent
      .post('/api/auth/login')
      .send({ email: 'bob@example.com', password: payload.password })
      .expect(200);
    const me = await agent.get('/api/auth/me').expect(200);
    expect(me.body.user.email).toBe('bob@example.com');
  });

  it('authenticates agents with an API token', async () => {
    const token = 'agent-token-1234567890';
    await prisma.user.create({
      data: {
        email: 'agent@example.com',
        name: 'Test Agent',
        kind: 'AGENT',
        apiTokenHash: hashApiToken(token),
      },
    });

    const me = await newAgent()
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(me.body.user).toMatchObject({ name: 'Test Agent', kind: 'AGENT' });

    const anonymous = await newAgent()
      .get('/api/auth/me')
      .set('Authorization', 'Bearer wrong-token')
      .expect(200);
    expect(anonymous.body.user).toBeNull();
  });
});
