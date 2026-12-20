import { beforeEach, describe, expect, it } from 'vitest';

import { app, newAgent, registerUser, resetDatabase } from './helpers.js';

const CRON_SECRET = 'test-cron-secret-that-is-long-enough';

describe('demo data reset', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('rejects requests without the cron secret', async () => {
    await newAgent().get('/api/admin/reset-demo').expect(401);
    await newAgent()
      .post('/api/admin/reset-demo')
      .set('Authorization', 'Bearer wrong-secret')
      .expect(401);
  });

  it('wipes visitor data and recreates the pristine demo board', async () => {
    const visitor = newAgent();
    await registerUser(visitor, { email: 'visitor@example.com' });
    await visitor.post('/api/boards').send({ name: 'Visitor board' }).expect(201);

    const reset = await newAgent()
      .get('/api/admin/reset-demo')
      .set('Authorization', `Bearer ${CRON_SECRET}`)
      .expect(200);
    expect(reset.body).toMatchObject({
      status: 'ok',
      board: { name: 'AgentBoard Launch' },
    });

    await newAgent()
      .post('/api/auth/login')
      .send({ email: 'visitor@example.com', password: 'password123' })
      .expect(401);

    const demo = newAgent();
    const login = await demo
      .post('/api/auth/login')
      .send({ email: 'demo@agentboard.dev', password: 'demo12345' })
      .expect(200);
    expect(login.body.user).toMatchObject({
      email: 'demo@agentboard.dev',
      name: 'Demo User',
      kind: 'HUMAN',
    });

    const boardsRes = await demo.get('/api/boards').expect(200);
    expect(boardsRes.body.boards).toHaveLength(1);
    const board = boardsRes.body.boards[0];
    expect(board).toMatchObject({
      name: 'AgentBoard Launch',
      _count: { members: 2, tasks: 5 },
    });

    const detail = (await demo.get(`/api/boards/${board.id}`).expect(200)).body.board;
    expect(detail.columns.map((column: { name: string }) => column.name)).toEqual([
      'Backlog',
      'In progress',
      'Review',
      'Done',
    ]);
    expect(detail.members).toHaveLength(2);
    const tasks = detail.columns.flatMap((column: { tasks: Array<{ title: string }> }) => column.tasks);
    expect(tasks).toHaveLength(5);
    const leased = tasks.find(
      (task: { title: string }) => task.title === 'Set up presence over WebSockets',
    );
    expect(leased.lockedBy).toMatchObject({ kind: 'AGENT', name: 'Claude Agent' });
    expect(new Date(leased.lockExpiresAt).getTime()).toBeGreaterThan(Date.now());

    const agent = await newAgent()
      .get('/api/auth/me')
      .set('Authorization', 'Bearer agentboard-demo-agent-token')
      .expect(200);
    expect(agent.body.user).toMatchObject({ email: 'agent@agentboard.dev', kind: 'AGENT' });

    // Calling it again yields the same pristine state.
    const second = await newAgent()
      .post('/api/admin/reset-demo')
      .set('Authorization', `Bearer ${CRON_SECRET}`)
      .expect(200);
    expect(second.body.board.name).toBe('AgentBoard Launch');
    // Sessions reference the previous user row, so visitors sign in again.
    await demo.get('/api/boards').expect(401);
    const demoAgain = newAgent();
    await demoAgain
      .post('/api/auth/login')
      .send({ email: 'demo@agentboard.dev', password: 'demo12345' })
      .expect(200);
    const boardsAgain = await demoAgain.get('/api/boards').expect(200);
    expect(boardsAgain.body.boards).toHaveLength(1);
    expect(boardsAgain.body.boards[0]._count).toEqual({ members: 2, tasks: 5 });
  });
});
