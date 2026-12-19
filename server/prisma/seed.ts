import { hashApiToken, hashPassword } from '../src/lib/auth.js';
import { prisma } from '../src/lib/prisma.js';

const DEMO_EMAIL = 'demo@agentboard.dev';
const DEMO_PASSWORD = 'demo12345';
const AGENT_EMAIL = 'agent@agentboard.dev';
const DEMO_AGENT_TOKEN = process.env.DEMO_AGENT_TOKEN ?? 'agentboard-demo-agent-token';

async function main() {
  const existing = await prisma.user.findUnique({ where: { email: DEMO_EMAIL } });
  if (existing) {
    const agent = await prisma.user.findUnique({ where: { email: AGENT_EMAIL } });
    if (agent && !agent.apiTokenHash) {
      await prisma.user.update({
        where: { id: agent.id },
        data: { apiTokenHash: hashApiToken(DEMO_AGENT_TOKEN) },
      });
    }
    console.log('Seed already applied (demo user exists); skipping.');
    return;
  }

  const passwordHash = await hashPassword(DEMO_PASSWORD);

  const demo = await prisma.user.create({
    data: {
      email: DEMO_EMAIL,
      name: 'Demo User',
      kind: 'HUMAN',
      passwordHash,
    },
  });

  const agent = await prisma.user.create({
    data: {
      email: AGENT_EMAIL,
      name: 'Claude Agent',
      kind: 'AGENT',
      apiTokenHash: hashApiToken(DEMO_AGENT_TOKEN),
    },
  });

  const board = await prisma.board.create({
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

  const t1 = await prisma.task.create({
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

  await prisma.task.create({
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

  const t3 = await prisma.task.create({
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

  await prisma.task.create({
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

  await prisma.task.create({
    data: {
      boardId: board.id,
      columnId: done.id,
      title: 'Scaffold monorepo with client and API',
      priority: 'LOW',
      position: 1000,
      createdById: demo.id,
    },
  });

  await prisma.comment.create({
    data: {
      taskId: t1.id,
      authorId: agent.id,
      body: 'I checked the schema. Lock fields on Task look good for atomic claims.',
    },
  });

  await prisma.activityLog.createMany({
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

  console.log(`Seeded board "${board.name}" for ${DEMO_EMAIL} (password: ${DEMO_PASSWORD}).`);
  console.log(`Agent "${agent.name}" API token: ${DEMO_AGENT_TOKEN}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
