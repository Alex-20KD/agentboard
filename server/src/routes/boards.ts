import { Router } from 'express';

import { requireBoardAccess } from '../lib/access.js';
import { logActivity } from '../lib/activity.js';
import { requireAuth } from '../lib/auth.js';
import { AppError } from '../lib/errors.js';
import { actorSelect, boardDetailInclude } from '../lib/includes.js';
import { prisma } from '../lib/prisma.js';
import { publishToBoard } from '../lib/realtime.js';
import {
  createBoardSchema,
  createColumnSchema,
  createTaskSchema,
  updateBoardSchema,
  updateColumnSchema,
  uuidSchema,
} from '../lib/validation.js';

export const boardsRouter = Router();
boardsRouter.use(requireAuth);

const DEFAULT_COLUMNS = ['To do', 'In progress', 'Done'];

boardsRouter.get('/', async (req, res) => {
  const userId = req.user!.id;
  const boards = await prisma.board.findMany({
    where: { members: { some: { userId } } },
    orderBy: { updatedAt: 'desc' },
    include: {
      owner: { select: actorSelect },
      _count: { select: { members: true, tasks: true } },
    },
  });
  res.json({ boards });
});

boardsRouter.post('/', async (req, res) => {
  const { name, description } = createBoardSchema.parse(req.body);
  const userId = req.user!.id;

  const board = await prisma.$transaction(async (tx) => {
    const created = await tx.board.create({
      data: {
        name,
        description: description ?? null,
        ownerId: userId,
        members: { create: { userId, role: 'OWNER' } },
        columns: {
          create: DEFAULT_COLUMNS.map((columnName, index) => ({
            name: columnName,
            position: (index + 1) * 1000,
          })),
        },
      },
      include: boardDetailInclude,
    });

    await logActivity(tx, {
      boardId: created.id,
      actorId: userId,
      action: 'board.created',
      metadata: { name: created.name },
    });

    return created;
  });

  res.status(201).json({ board });
});

boardsRouter.get('/:boardId', async (req, res) => {
  const boardId = uuidSchema.parse(req.params.boardId);
  await requireBoardAccess(boardId, req.user!.id);

  const board = await prisma.board.findUnique({
    where: { id: boardId },
    include: boardDetailInclude,
  });

  if (!board) throw new AppError(404, 'BOARD_NOT_FOUND', 'Board not found');
  res.json({ board });
});

boardsRouter.patch('/:boardId', async (req, res) => {
  const boardId = uuidSchema.parse(req.params.boardId);
  const userId = req.user!.id;
  await requireBoardAccess(boardId, userId);

  const data = updateBoardSchema.parse(req.body);
  await prisma.$transaction(async (tx) => {
    await tx.board.update({
      where: { id: boardId },
      data: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.description !== undefined ? { description: data.description } : {}),
      },
    });
    await logActivity(tx, {
      boardId,
      actorId: userId,
      action: 'board.updated',
      metadata: { fields: Object.keys(data) },
    });
  });

  const board = await prisma.board.findUniqueOrThrow({
    where: { id: boardId },
    include: boardDetailInclude,
  });
  publishToBoard(boardId, {
    type: 'board.updated',
    boardId,
    board: { id: board.id, name: board.name, description: board.description },
  });
  res.json({ board });
});

boardsRouter.delete('/:boardId', async (req, res) => {
  const boardId = uuidSchema.parse(req.params.boardId);
  const access = await requireBoardAccess(boardId, req.user!.id);

  if (access.role !== 'OWNER') {
    throw new AppError(403, 'FORBIDDEN', 'Only the board owner can delete this board');
  }

  await prisma.board.delete({ where: { id: boardId } });
  publishToBoard(boardId, { type: 'board.deleted', boardId });
  res.status(204).end();
});

boardsRouter.post('/:boardId/columns', async (req, res) => {
  const boardId = uuidSchema.parse(req.params.boardId);
  const userId = req.user!.id;
  await requireBoardAccess(boardId, userId);

  const { name } = createColumnSchema.parse(req.body);

  const column = await prisma.$transaction(async (tx) => {
    const last = await tx.column.findFirst({
      where: { boardId },
      orderBy: { position: 'desc' },
      select: { position: true },
    });

    const created = await tx.column.create({
      data: { boardId, name, position: (last?.position ?? 0) + 1000 },
    });
    await logActivity(tx, {
      boardId,
      actorId: userId,
      action: 'column.created',
      metadata: { columnId: created.id, name: created.name },
    });
    return created;
  });

  publishToBoard(boardId, { type: 'column.created', boardId, column });
  res.status(201).json({ column });
});

boardsRouter.patch('/:boardId/columns/:columnId', async (req, res) => {
  const boardId = uuidSchema.parse(req.params.boardId);
  const columnId = uuidSchema.parse(req.params.columnId);
  const userId = req.user!.id;
  await requireBoardAccess(boardId, userId);

  const { name } = updateColumnSchema.parse(req.body);
  const existing = await prisma.column.findFirst({ where: { id: columnId, boardId } });
  if (!existing) throw new AppError(404, 'COLUMN_NOT_FOUND', 'Column not found');

  const column = await prisma.$transaction(async (tx) => {
    const updated = await tx.column.update({ where: { id: columnId }, data: { name } });
    await logActivity(tx, {
      boardId,
      actorId: userId,
      action: 'column.updated',
      metadata: { columnId, from: existing.name, to: name },
    });
    return updated;
  });

  publishToBoard(boardId, { type: 'column.updated', boardId, column });
  res.json({ column });
});

boardsRouter.delete('/:boardId/columns/:columnId', async (req, res) => {
  const boardId = uuidSchema.parse(req.params.boardId);
  const columnId = uuidSchema.parse(req.params.columnId);
  const userId = req.user!.id;
  await requireBoardAccess(boardId, userId);

  const existing = await prisma.column.findFirst({
    where: { id: columnId, boardId },
    include: { _count: { select: { tasks: true } } },
  });
  if (!existing) throw new AppError(404, 'COLUMN_NOT_FOUND', 'Column not found');

  const now = new Date();
  const foreignLock = await prisma.task.findFirst({
    where: {
      columnId,
      lockedById: { not: null },
      lockExpiresAt: { gt: now },
      NOT: { lockedById: userId },
    },
    select: { title: true, lockedBy: { select: actorSelect } },
  });
  if (foreignLock) {
    throw new AppError(
      409,
      'TASK_LOCKED',
      `Column contains "${foreignLock.title}", claimed by ${foreignLock.lockedBy?.name ?? 'another actor'}`,
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.column.delete({ where: { id: columnId } });
    await logActivity(tx, {
      boardId,
      actorId: userId,
      action: 'column.deleted',
      metadata: { name: existing.name, tasksDeleted: existing._count.tasks },
    });
  });

  publishToBoard(boardId, { type: 'column.deleted', boardId, columnId });
  res.status(204).end();
});

boardsRouter.post('/:boardId/tasks', async (req, res) => {
  const boardId = uuidSchema.parse(req.params.boardId);
  const userId = req.user!.id;
  await requireBoardAccess(boardId, userId);

  const data = createTaskSchema.parse(req.body);

  const column = await prisma.column.findFirst({
    where: { id: data.columnId, boardId },
    select: { id: true, name: true },
  });
  if (!column) {
    throw new AppError(400, 'INVALID_COLUMN', 'Column does not belong to this board');
  }

  if (data.assigneeId) {
    const member = await prisma.boardMember.findUnique({
      where: { boardId_userId: { boardId, userId: data.assigneeId } },
      select: { userId: true },
    });
    if (!member) {
      throw new AppError(400, 'INVALID_ASSIGNEE', 'Assignee must be a member of the board');
    }
  }

  const task = await prisma.$transaction(async (tx) => {
    const last = await tx.task.findFirst({
      where: { columnId: column.id },
      orderBy: { position: 'desc' },
      select: { position: true },
    });

    const created = await tx.task.create({
      data: {
        boardId,
        columnId: column.id,
        title: data.title,
        description: data.description ?? null,
        priority: data.priority ?? 'MEDIUM',
        assigneeId: data.assigneeId ?? null,
        createdById: userId,
        position: (last?.position ?? 0) + 1000,
      },
      include: {
        assignee: { select: actorSelect },
        createdBy: { select: actorSelect },
        lockedBy: { select: actorSelect },
        _count: { select: { comments: true } },
      },
    });

    await logActivity(tx, {
      boardId,
      taskId: created.id,
      actorId: userId,
      action: 'task.created',
      metadata: { title: created.title, column: column.name },
    });

    return created;
  });

  publishToBoard(boardId, { type: 'task.created', boardId, task });
  res.status(201).json({ task });
});

boardsRouter.get('/:boardId/activity', async (req, res) => {
  const boardId = uuidSchema.parse(req.params.boardId);
  await requireBoardAccess(boardId, req.user!.id);

  const rawLimit = Number(req.query.limit ?? 50);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100) : 50;

  const activities = await prisma.activityLog.findMany({
    where: { boardId },
    orderBy: { createdAt: 'desc' },
    take: limit,
    include: {
      actor: { select: actorSelect },
      task: { select: { id: true, title: true } },
    },
  });

  res.json({ activities });
});
