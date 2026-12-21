import { beforeEach, describe, expect, it } from 'vitest';

import { hashApiToken } from '../src/lib/auth.js';
import { prisma } from '../src/lib/prisma.js';
import { createBoard, newAgent, registerUser, resetDatabase } from './helpers.js';

async function setupBoard() {
  const ownerAgent = newAgent();
  const { user: owner } = await registerUser(ownerAgent, { name: 'Owner' });
  const board = await createBoard(ownerAgent, 'Agent Board');
  return { ownerAgent, owner, board };
}

describe('board agents', () => {
  beforeEach(resetDatabase);

  it('lets the owner create an agent and returns a working token once', async () => {
    const { ownerAgent, board } = await setupBoard();

    const res = await ownerAgent
      .post(`/api/boards/${board.id}/agents`)
      .send({ name: 'Claude Test' })
      .expect(201);

    expect(res.body.agent).toMatchObject({ name: 'Claude Test' });
    expect(res.body.token).toMatch(/^ab_agent_/);
    expect(res.body.agent).not.toHaveProperty('apiTokenHash');

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: res.body.agent.id },
      select: { kind: true, apiTokenHash: true },
    });
    expect(stored.kind).toBe('AGENT');
    expect(stored.apiTokenHash).toBe(hashApiToken(res.body.token));
    expect(stored.apiTokenHash).not.toBe(res.body.token);

    const detail = await ownerAgent.get(`/api/boards/${board.id}`).expect(200);
    expect(detail.body.board.members.map((m: { user: { name: string } }) => m.user.name)).toContain(
      'Claude Test',
    );

    const list = await ownerAgent.get(`/api/boards/${board.id}/agents`).expect(200);
    expect(list.body.agents).toHaveLength(1);
    expect(list.body.agents[0]).toMatchObject({ id: res.body.agent.id, name: 'Claude Test' });
    expect(list.body.agents[0]).not.toHaveProperty('apiTokenHash');

    const agentApi = newAgent();
    const me = await agentApi
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${res.body.token}`)
      .expect(200);
    expect(me.body.user).toMatchObject({ name: 'Claude Test', kind: 'AGENT' });
    const boards = await agentApi
      .get('/api/boards')
      .set('Authorization', `Bearer ${res.body.token}`)
      .expect(200);
    expect(boards.body.boards.map((b: { id: string }) => b.id)).toEqual([board.id]);
  });

  it('restricts agent management to the board owner', async () => {
    const { board } = await setupBoard();
    const memberAgent = newAgent();
    const { user: member } = await registerUser(memberAgent, { name: 'Member' });
    await prisma.boardMember.create({
      data: { boardId: board.id, userId: member.id, role: 'MEMBER' },
    });

    const forbidden = await memberAgent
      .post(`/api/boards/${board.id}/agents`)
      .send({ name: 'Sneaky Agent' })
      .expect(403);
    expect(forbidden.body.error.code).toBe('FORBIDDEN');

    // Any member can still list the board's agents.
    await memberAgent.get(`/api/boards/${board.id}/agents`).expect(200);

    const outsiderAgent = newAgent();
    await registerUser(outsiderAgent, { name: 'Outsider' });
    await outsiderAgent
      .post(`/api/boards/${board.id}/agents`)
      .send({ name: 'Nope' })
      .expect(404);
  });

  it('validates the agent name', async () => {
    const { ownerAgent, board } = await setupBoard();

    const empty = await ownerAgent
      .post(`/api/boards/${board.id}/agents`)
      .send({ name: '   ' })
      .expect(400);
    expect(empty.body.error.code).toBe('VALIDATION_ERROR');

    await ownerAgent
      .post(`/api/boards/${board.id}/agents`)
      .send({ name: 'x'.repeat(61) })
      .expect(400);
  });

  it('rotates a token, invalidating the previous one', async () => {
    const { ownerAgent, board } = await setupBoard();
    const created = await ownerAgent
      .post(`/api/boards/${board.id}/agents`)
      .send({ name: 'Rotate Me' })
      .expect(201);

    const rotated = await ownerAgent
      .post(`/api/boards/${board.id}/agents/${created.body.agent.id}/token`)
      .expect(200);
    expect(rotated.body.token).toMatch(/^ab_agent_/);
    expect(rotated.body.token).not.toBe(created.body.token);
    expect(rotated.body.agent).not.toHaveProperty('apiTokenHash');

    await newAgent()
      .get('/api/boards')
      .set('Authorization', `Bearer ${created.body.token}`)
      .expect(401);
    await newAgent()
      .get('/api/boards')
      .set('Authorization', `Bearer ${rotated.body.token}`)
      .expect(200);
  });

  it('removes an agent and revokes its token, keeping task history valid', async () => {
    const { ownerAgent, board } = await setupBoard();
    const created = await ownerAgent
      .post(`/api/boards/${board.id}/agents`)
      .send({ name: 'Temp Agent' })
      .expect(201);
    const token = created.body.token as string;
    const agentId = created.body.agent.id as string;

    // The agent claims a task, then the owner removes it from the board.
    const task = await ownerAgent
      .post(`/api/boards/${board.id}/tasks`)
      .send({ columnId: board.columns[0]!.id, title: 'Agent work' })
      .expect(201);
    await newAgent()
      .post(`/api/tasks/${task.body.task.id}/claim`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    await ownerAgent.delete(`/api/boards/${board.id}/agents/${agentId}`).expect(204);

    const detail = await ownerAgent.get(`/api/boards/${board.id}`).expect(200);
    expect(
      detail.body.board.members.some((m: { userId: string }) => m.userId === agentId),
    ).toBe(false);

    await newAgent().get('/api/boards').set('Authorization', `Bearer ${token}`).expect(401);

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: agentId },
      select: { apiTokenHash: true },
    });
    expect(stored.apiTokenHash).toBeNull();

    // Task still exists with its historical lock reference.
    await ownerAgent.get(`/api/tasks/${task.body.task.id}`).expect(200);

    const activity = await ownerAgent.get(`/api/boards/${board.id}/activity`).expect(200);
    const actions = activity.body.activities.map((a: { action: string }) => a.action);
    expect(actions).toContain('agent.created');
    expect(actions).toContain('agent.removed');

    await ownerAgent.delete(`/api/boards/${board.id}/agents/${agentId}`).expect(404);
  });
});
