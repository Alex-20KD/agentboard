import { randomBytes, randomUUID } from 'node:crypto';

import { Router, type Request } from 'express';

import { requireBoardAccess, requireBoardOwner } from '../lib/access.js';
import { logActivity } from '../lib/activity.js';
import { hashApiToken, requireAuth } from '../lib/auth.js';
import { AppError } from '../lib/errors.js';
import { actorSelect } from '../lib/includes.js';
import { prisma } from '../lib/prisma.js';
import { publishToBoard } from '../lib/realtime.js';
import { createAgentSchema, uuidSchema } from '../lib/validation.js';

export const agentsRouter = Router({ mergeParams: true });
agentsRouter.use(requireAuth);

const AGENT_EMAIL_DOMAIN = 'agents.agentboard.local';

function generateAgentToken(): string {
  return `ab_agent_${randomBytes(32).toString('base64url')}`;
}

// Params inherited from the parent mount (`/api/boards/:boardId/agents`).
function boardIdOf(req: Request): string {
  return uuidSchema.parse((req.params as { boardId?: string }).boardId);
}

function agentIdOf(req: Request): string {
  return uuidSchema.parse((req.params as { agentId?: string }).agentId);
}

/**
 * Lists the AI agents that are members of a board. Any board member can see
 * them; only the owner can create, rotate tokens or remove them.
 */
agentsRouter.get('/', async (req, res) => {
  const boardId = boardIdOf(req);
  await requireBoardAccess(boardId, req.user!.id);

  const memberships = await prisma.boardMember.findMany({
    where: { boardId, user: { kind: 'AGENT' } },
    orderBy: { joinedAt: 'asc' },
    include: {
      user: { select: { id: true, name: true, email: true, createdAt: true } },
    },
  });

  res.json({
    agents: memberships.map((membership) => ({
      ...membership.user,
      joinedAt: membership.joinedAt,
    })),
  });
});

/**
 * Creates an agent identity that is a member of this board and returns its API
 * token once. Only the SHA-256 hash is persisted; the plaintext cannot be
 * recovered later, only rotated.
 */
agentsRouter.post('/', async (req, res) => {
  const boardId = boardIdOf(req);
  const actorId = req.user!.id;
  await requireBoardOwner(boardId, actorId);

  const { name } = createAgentSchema.parse(req.body);
  const token = generateAgentToken();

  const { agent, member } = await prisma.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: {
        email: `agent-${randomUUID()}@${AGENT_EMAIL_DOMAIN}`,
        name,
        kind: 'AGENT',
        apiTokenHash: hashApiToken(token),
      },
      select: { id: true, name: true, email: true, createdAt: true },
    });

    const membership = await tx.boardMember.create({
      data: { boardId, userId: created.id, role: 'MEMBER' },
      include: { user: { select: actorSelect } },
    });

    await logActivity(tx, {
      boardId,
      actorId,
      action: 'agent.created',
      metadata: { name },
    });

    return { agent: created, member: membership };
  });

  publishToBoard(boardId, { type: 'board.member_added', boardId, member });
  res.status(201).json({ agent, token });
});

agentsRouter.post('/:agentId/token', async (req, res) => {
  const boardId = boardIdOf(req);
  const agentId = agentIdOf(req);
  const actorId = req.user!.id;
  await requireBoardOwner(boardId, actorId);

  const membership = await prisma.boardMember.findUnique({
    where: { boardId_userId: { boardId, userId: agentId } },
    include: {
      user: { select: { id: true, name: true, email: true, createdAt: true, kind: true } },
    },
  });

  if (!membership || membership.user.kind !== 'AGENT') {
    throw new AppError(404, 'AGENT_NOT_FOUND', 'Agent not found on this board');
  }

  const token = generateAgentToken();
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: agentId },
      data: { apiTokenHash: hashApiToken(token) },
    });
    await logActivity(tx, {
      boardId,
      actorId,
      action: 'agent.token_rotated',
      metadata: { name: membership.user.name },
    });
  });

  const { kind: _kind, ...agent } = membership.user;
  res.json({ agent, token });
});

agentsRouter.delete('/:agentId', async (req, res) => {
  const boardId = boardIdOf(req);
  const agentId = agentIdOf(req);
  const actorId = req.user!.id;
  await requireBoardOwner(boardId, actorId);

  const membership = await prisma.boardMember.findUnique({
    where: { boardId_userId: { boardId, userId: agentId } },
    include: { user: { select: { id: true, name: true, kind: true } } },
  });

  if (!membership || membership.user.kind !== 'AGENT') {
    throw new AppError(404, 'AGENT_NOT_FOUND', 'Agent not found on this board');
  }
  if (membership.role === 'OWNER') {
    throw new AppError(400, 'AGENT_IS_OWNER', 'The board owner cannot be removed as an agent');
  }

  await prisma.$transaction(async (tx) => {
    await tx.boardMember.delete({
      where: { boardId_userId: { boardId, userId: agentId } },
    });
    // Revokes every token for this agent. The user row is kept so authored
    // comments, activity and task history remain intact.
    await tx.user.update({
      where: { id: agentId },
      data: { apiTokenHash: null },
    });
    await logActivity(tx, {
      boardId,
      actorId,
      action: 'agent.removed',
      metadata: { name: membership.user.name },
    });
  });

  publishToBoard(boardId, { type: 'board.member_removed', boardId, userId: agentId });
  res.status(204).end();
});
