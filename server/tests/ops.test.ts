import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../src/lib/prisma.js';
import { newAgent, registerUser, resetDatabase } from './helpers.js';

const CRON_SECRET = 'test-cron-secret-that-is-long-enough';

describe('production operations endpoints', () => {
  beforeEach(async () => {
    await resetDatabase();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports database health from /api/health', async () => {
    const res = await newAgent().get('/api/health').expect(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      service: 'agentboard-api',
      checks: { database: 'ok' },
    });
    expect(typeof res.body.timestamp).toBe('string');
  });

  it('returns 503 from /api/health when the database probe fails', async () => {
    vi.spyOn(prisma, '$queryRaw').mockRejectedValueOnce(new Error('database offline'));
    const res = await newAgent().get('/api/health').expect(503);
    expect(res.body).toMatchObject({
      status: 'error',
      service: 'agentboard-api',
      checks: { database: 'error' },
    });
  });

  it('captures unhandled errors grouped by fingerprint and lets ops resolve them', async () => {
    const agent = newAgent();
    const { user } = await registerUser(agent);
    const message = `database exploded for ${user.id}`;

    vi.spyOn(prisma.board, 'findMany').mockRejectedValueOnce(new Error(message));
    const failed = await agent.get('/api/boards').expect(500);
    expect(failed.body).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' },
    });

    const events = await prisma.errorEvent.findMany();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      name: 'Error',
      message,
      method: 'GET',
      path: '/api/boards',
      count: 1,
      resolvedAt: null,
    });
    expect(events[0]!.stack).toContain('Error: database exploded');

    // The same failure increments count instead of inserting a new row.
    vi.spyOn(prisma.board, 'findMany').mockRejectedValueOnce(new Error(message));
    await agent.get('/api/boards').expect(500);
    const grouped = await prisma.errorEvent.findMany();
    expect(grouped).toHaveLength(1);
    expect(grouped[0]!.count).toBe(2);

    // Admin endpoints require the cron secret.
    await newAgent().get('/api/admin/errors').expect(401);
    await newAgent()
      .post('/api/admin/errors/resolve')
      .send({})
      .expect(401);

    const listed = await newAgent()
      .get('/api/admin/errors')
      .set('Authorization', `Bearer ${CRON_SECRET}`)
      .expect(200);
    expect(listed.body.counts).toEqual({ unresolved: 1, resolved: 0 });
    expect(listed.body.errors).toHaveLength(1);
    expect(listed.body.errors[0]).toMatchObject({
      id: events[0]!.id,
      message,
      count: 2,
    });

    const resolved = await newAgent()
      .post('/api/admin/errors/resolve')
      .set('Authorization', `Bearer ${CRON_SECRET}`)
      .send({})
      .expect(200);
    expect(resolved.body.resolved).toBe(1);

    const afterResolve = await newAgent()
      .get('/api/admin/errors')
      .set('Authorization', `Bearer ${CRON_SECRET}`)
      .expect(200);
    expect(afterResolve.body.counts).toEqual({ unresolved: 0, resolved: 1 });
    expect(afterResolve.body.errors).toHaveLength(0);

    const resolvedList = await newAgent()
      .get('/api/admin/errors?status=resolved')
      .set('Authorization', `Bearer ${CRON_SECRET}`)
      .expect(200);
    expect(resolvedList.body.errors).toHaveLength(1);

    // A recurring error reopens the resolved group.
    vi.spyOn(prisma.board, 'findMany').mockRejectedValueOnce(new Error(message));
    await agent.get('/api/boards').expect(500);
    const reopened = await prisma.errorEvent.findFirstOrThrow();
    expect(reopened.resolvedAt).toBeNull();
    expect(reopened.count).toBe(3);

    // Resolving a single id and handling unknown ids.
    const single = await newAgent()
      .post('/api/admin/errors/resolve')
      .set('Authorization', `Bearer ${CRON_SECRET}`)
      .send({ id: events[0]!.id })
      .expect(200);
    expect(single.body.resolved).toBe(1);
    await newAgent()
      .post('/api/admin/errors/resolve')
      .set('Authorization', `Bearer ${CRON_SECRET}`)
      .send({ id: crypto.randomUUID() })
      .expect(404);
  });
});
