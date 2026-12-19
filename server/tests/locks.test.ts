import { beforeEach, describe, expect, it } from 'vitest';

import { hashApiToken } from '../src/lib/auth.js';
import { prisma } from '../src/lib/prisma.js';
import { createBoard, newAgent, registerUser, resetDatabase } from './helpers.js';

async function setupBoardWithTask() {
  const owner = newAgent();
  const { user: ownerUser } = await registerUser(owner, { email: 'owner@locks.test' });
  const board = await createBoard(owner, 'Locks board');
  const column = board.columns[0]!;
  const taskRes = await owner
    .post(`/api/boards/${board.id}/tasks`)
    .send({ title: 'Shared task', columnId: column.id })
    .expect(201);
  const taskId = taskRes.body.task.id as string;

  const member = newAgent();
  const { user: memberUser } = await registerUser(member, { email: 'member@locks.test' });
  await prisma.boardMember.create({
    data: { boardId: board.id, userId: memberUser.id, role: 'MEMBER' },
  });

  return { owner, ownerUser, member, memberUser, board, column, taskId };
}

describe('task leases (locks)', () => {
  beforeEach(resetDatabase);

  it('lets one actor claim, blocks everyone else with 409, and releases cleanly', async () => {
    const { owner, ownerUser, member, board, column, taskId } = await setupBoardWithTask();

    const claim = await owner.post(`/api/tasks/${taskId}/claim`).expect(200);
    expect(claim.body.task.lockedById).toBe(ownerUser.id);
    expect(claim.body.task.lockedBy).toMatchObject({ id: ownerUser.id, kind: 'HUMAN' });
    const firstExpiry = new Date(claim.body.task.lockExpiresAt).getTime();
    expect(firstExpiry).toBeGreaterThan(Date.now());

    // Claiming again renews the lease for the same actor.
    await new Promise((resolve) => setTimeout(resolve, 15));
    const renew = await owner.post(`/api/tasks/${taskId}/claim`).expect(200);
    expect(new Date(renew.body.task.lockExpiresAt).getTime()).toBeGreaterThanOrEqual(firstExpiry);

    // Another member cannot claim it and learns who holds it.
    const conflict = await member.post(`/api/tasks/${taskId}/claim`).expect(409);
    expect(conflict.body.error.code).toBe('TASK_LOCKED');
    expect(conflict.body.error.details).toMatchObject({
      lockedBy: { id: ownerUser.id, kind: 'HUMAN' },
    });
    expect(conflict.body.error.message).toContain('Test User');

    // Writes are blocked while another actor holds the lease...
    await member.patch(`/api/tasks/${taskId}`).send({ title: 'Hijacked' }).expect(409);
    await member.post(`/api/tasks/${taskId}/move`).send({ columnId: column.id, index: 0 }).expect(409);
    await member.delete(`/api/tasks/${taskId}`).expect(409);
    await member.post(`/api/tasks/${taskId}/release`).expect(409);

    // ...but reading and commenting are still allowed.
    await member.get(`/api/tasks/${taskId}`).expect(200);
    await member
      .post(`/api/tasks/${taskId}/comments`)
      .send({ body: 'Waiting for your lease to expire or be released.' })
      .expect(201);

    // The holder can release.
    const release = await owner.post(`/api/tasks/${taskId}/release`).expect(200);
    expect(release.body.task.lockedById).toBeNull();
    expect(release.body.task.lockExpiresAt).toBeNull();

    // Release is idempotent for already-free tasks.
    await owner.post(`/api/tasks/${taskId}/release`).expect(200);

    // Now the other member can claim and edit.
    const secondClaim = await member.post(`/api/tasks/${taskId}/claim`).expect(200);
    expect(secondClaim.body.task.lockedBy.kind).toBe('HUMAN');
    await member.patch(`/api/tasks/${taskId}`).send({ title: 'Edited under my lease' }).expect(200);

    const activity = await owner.get(`/api/boards/${board.id}/activity`).expect(200);
    const actions = activity.body.activities.map((entry: { action: string }) => entry.action);
    expect(actions).toContain('task.claimed');
    expect(actions).toContain('task.lease_renewed');
    expect(actions).toContain('task.released');
  });

  it('treats expired leases as free and lets another actor take over', async () => {
    const { owner, member, memberUser, column, taskId, board } = await setupBoardWithTask();

    await member.post(`/api/tasks/${taskId}/claim`).expect(200);
    await prisma.task.update({
      where: { id: taskId },
      data: { lockExpiresAt: new Date(Date.now() - 60_000) },
    });

    // Expired locks do not block edits or column deletion checks...
    await owner.patch(`/api/tasks/${taskId}`).send({ title: 'Unstuck' }).expect(200);

    // ...and the next claim atomically takes the lease over.
    const takeover = await owner.post(`/api/tasks/${taskId}/claim`).expect(200);
    expect(takeover.body.task.lockedById).not.toBe(memberUser.id);
    expect(new Date(takeover.body.task.lockExpiresAt).getTime()).toBeGreaterThan(Date.now());

    // A fresh active lock by someone else blocks deleting the column.
    const blocked = await member
      .delete(`/api/boards/${board.id}/columns/${column.id}`)
      .expect(409);
    expect(blocked.body.error.code).toBe('TASK_LOCKED');
  });

  it('allows exactly one winner when two actors claim concurrently', async () => {
    const { owner, ownerUser, member, memberUser, board, column } = await setupBoardWithTask();
    const taskRes = await owner
      .post(`/api/boards/${board.id}/tasks`)
      .send({ title: 'Contested task', columnId: column.id })
      .expect(201);
    const taskId = taskRes.body.task.id as string;

    const [a, b] = await Promise.all([
      owner.post(`/api/tasks/${taskId}/claim`),
      member.post(`/api/tasks/${taskId}/claim`),
    ]);
    const statuses = [a.status, b.status].sort((x, y) => x - y);
    expect(statuses).toEqual([200, 409]);

    const ownerWon = a.status === 200;
    const winnerId = ownerWon ? ownerUser.id : memberUser.id;
    const winner = ownerWon ? a : b;
    const loser = ownerWon ? b : a;

    expect(winner.body.task.lockedById).toBe(winnerId);
    const stored = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
    expect(stored.lockedById).toBe(winnerId);
    expect(stored.lockExpiresAt).not.toBeNull();
    expect(stored.lockExpiresAt!.getTime()).toBeGreaterThan(Date.now());

    expect(loser.body.error.code).toBe('TASK_LOCKED');
    expect(loser.body.error.details.lockedBy.id).toBe(winnerId);

    const claims = await prisma.activityLog.count({
      where: { taskId, action: 'task.claimed' },
    });
    expect(claims).toBe(1);
  });

  it('lets an agent authenticate with an API token and claim a task humans cannot take', async () => {
    const { owner, board, column, taskId } = await setupBoardWithTask();
    const token = 'agent-lock-test-token';
    const agent = await prisma.user.create({
      data: {
        email: 'agent@locks.test',
        name: 'Lock Agent',
        kind: 'AGENT',
        apiTokenHash: hashApiToken(token),
      },
    });
    await prisma.boardMember.create({
      data: { boardId: board.id, userId: agent.id, role: 'MEMBER' },
    });

    const claim = await newAgent()
      .post(`/api/tasks/${taskId}/claim`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(claim.body.task.lockedBy).toMatchObject({ id: agent.id, name: 'Lock Agent', kind: 'AGENT' });

    const humanAttempt = await owner.post(`/api/tasks/${taskId}/claim`).expect(409);
    expect(humanAttempt.body.error.details.lockedBy).toMatchObject({
      name: 'Lock Agent',
      kind: 'AGENT',
    });

    // The agent can release its own lease.
    await newAgent()
      .post(`/api/tasks/${taskId}/release`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    await owner.post(`/api/tasks/${taskId}/claim`).expect(200);
  });
});
