import type { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { hashApiToken, hashPassword } from './auth.js';
import { env } from './env.js';
import { prisma } from './prisma.js';

export const DEMO_EMAIL = 'demo@agentboard.dev';
export const DEMO_PASSWORD = 'demo12345';
export const AGENT_EMAIL = 'agent@agentboard.dev';

type Db = PrismaClient | Prisma.TransactionClient;

export function demoAgentToken(): string {
  return process.env.DEMO_AGENT_TOKEN ?? 'agentboard-demo-agent-token';
}

/**
 * Creates the pristine public demo: a human, an agent teammate, a board with
 * default columns, sample tasks (one leased by the agent), a comment and some
 * activity history. Runs inside the provided client/transaction.
 */
export async function seedDemoData(db: Db): Promise<{ boardId: string; boardName: string }> {
  if (env.NODE_ENV === 'production') {
    throw new Error('Demo data is only available in local development and tests');
  }

  const passwordHash = await hashPassword(DEMO_PASSWORD);

  const demo = await db.user.create({
    data: {
      email: DEMO_EMAIL,
      name: 'Demo User',
      kind: 'HUMAN',
      passwordHash,
    },
  });

  const agent = await db.user.create({
    data: {
      email: AGENT_EMAIL,
      name: 'Claude Agent',
      kind: 'AGENT',
      apiTokenHash: hashApiToken(demoAgentToken()),
    },
  });

  const board = await db.board.create({
    data: {
      name: 'AgentBoard Launch',
      description: 'Coordinate the launch of AgentBoard between a human and an AI agent.',
      ownerId: demo.id,
      members: {
        create: [
          { userId: demo.id, role: 'OWNER' },
          { userId: agent.id, role: 'MEMBER' },
        ],
      },
      columns: {
        create: [
          { name: 'Backlog', position: 1000 },
          { name: 'In progress', position: 2000 },
          { name: 'Review', position: 3000 },
          { name: 'Done', position: 4000 },
        ],
      },
    },
    include: { columns: { orderBy: { position: 'asc' } } },
  });

  const [backlog, inProgress, review, done] = board.columns;

  if (!backlog || !inProgress || !review || !done) {
    throw new Error('Default columns were not created');
  }

  const now = new Date();
  const demoLeaseEndsAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

  const t1 = await db.task.create({
    data: {
      boardId: board.id,
      columnId: backlog.id,
      title: 'Design the board data model',
      description: 'Boards, columns, tasks, memberships and an append-only activity log.',
      priority: 'HIGH',
      position: 1000,
      createdById: demo.id,
      assigneeId: demo.id,
    },
  });

  await db.task.create({
    data: {
      boardId: board.id,
      columnId: backlog.id,
      title: 'Write MCP tool descriptions',
      description: 'Clear descriptions so an agent knows when to call claim_task and list_active_work.',
      priority: 'MEDIUM',
      position: 2000,
      createdById: demo.id,
      assigneeId: agent.id,
    },
  });

  const t3 = await db.task.create({
    data: {
      boardId: board.id,
      columnId: inProgress.id,
      title: 'Draft README pitch and demo script',
      description: 'Explain the two-tab demo: a human and an agent coordinating on the same task.',
      priority: 'MEDIUM',
      position: 1000,
      createdById: demo.id,
      assigneeId: demo.id,
    },
  });

  await db.task.create({
    data: {
      boardId: board.id,
      columnId: review.id,
      title: 'Set up presence over WebSockets',
      description: 'Show who is online and which task each actor is viewing.',
      priority: 'HIGH',
      position: 1000,
      createdById: demo.id,
      assigneeId: agent.id,
      lockedById: agent.id,
      lockedAt: now,
      lockExpiresAt: demoLeaseEndsAt,
    },
  });

  await db.task.create({
    data: {
      boardId: board.id,
      columnId: done.id,
      title: 'Scaffold monorepo with client and API',
      priority: 'LOW',
      position: 1000,
      createdById: demo.id,
    },
  });

  await db.comment.create({
    data: {
      taskId: t1.id,
      authorId: agent.id,
      body: 'I checked the schema. Lock fields on Task look good for atomic claims.',
    },
  });

  await db.activityLog.createMany({
    data: [
      {
        boardId: board.id,
        actorId: demo.id,
        action: 'board.created',
        metadata: { name: board.name },
      },
      {
        boardId: board.id,
        taskId: t1.id,
        actorId: demo.id,
        action: 'task.created',
        metadata: { title: t1.title, column: backlog.name },
      },
      {
        boardId: board.id,
        taskId: t3.id,
        actorId: agent.id,
        action: 'task.moved',
        metadata: { title: t3.title, toColumn: inProgress.name },
      },
    ],
  });

  return { boardId: board.id, boardName: board.name };
}

/** Idempotent seed used by `pnpm --filter server db:seed` and local setup. */
export async function ensureDemoSeed(): Promise<{ seeded: boolean; boardId: string | null }> {
  const existing = await prisma.user.findUnique({ where: { email: DEMO_EMAIL } });
  if (existing) {
    const agent = await prisma.user.findUnique({ where: { email: AGENT_EMAIL } });
    if (agent && !agent.apiTokenHash) {
      await prisma.user.update({
        where: { id: agent.id },
        data: { apiTokenHash: hashApiToken(demoAgentToken()) },
      });
    }
    return { seeded: false, boardId: null };
  }

  const { boardId } = await seedDemoData(prisma);
  return { seeded: true, boardId };
}

/**
 * Wipes all board/user data and recreates the pristine demo in one
 * transaction. Local development and tests only; disabled in production so it
 * can never delete real accounts.
 */
export async function resetDemoData(): Promise<{ boardId: string; boardName: string }> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(
        'TRUNCATE TABLE "RealtimePresence", "ActivityLog", "Comment", "Task", "columns", "BoardMember", "Board", "User" RESTART IDENTITY CASCADE',
      );
      return seedDemoData(tx);
    },
    { maxWait: 10_000, timeout: 30_000 },
  );
}
