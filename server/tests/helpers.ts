import request from 'supertest';

import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';

export const app = createApp();
type TestAgent = ReturnType<typeof request.agent>;

export async function resetDatabase() {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "ErrorEvent", "RealtimePresence", "ActivityLog", "Comment", "Task", "columns", "BoardMember", "Board", "EmailToken", "RateLimitBucket", "User" RESTART IDENTITY CASCADE',
  );
}

export async function registerUser(
  agent: TestAgent,
  overrides: Partial<{ email: string; name: string; password: string }> = {},
) {
  const payload = {
    email: overrides.email ?? `user-${crypto.randomUUID()}@example.com`,
    name: overrides.name ?? 'Test User',
    password: overrides.password ?? 'password123',
  };
  const res = await agent.post('/api/auth/register').send(payload).expect(201);
  return { user: res.body.user as { id: string; email: string; name: string }, payload };
}

export async function createBoard(agent: TestAgent, name = 'Test Board') {
  const res = await agent.post('/api/boards').send({ name }).expect(201);
  return res.body.board as {
    id: string;
    name: string;
    columns: Array<{ id: string; name: string; position: number }>;
  };
}

export function newAgent() {
  return request.agent(app);
}
