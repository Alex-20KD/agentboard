import { Router } from 'express';

import { requireTaskAccess } from '../lib/access.js';
import { logActivity } from '../lib/activity.js';
import { requireAuth } from '../lib/auth.js';
import { AppError } from '../lib/errors.js';
import { actorSelect, taskInclude } from '../lib/includes.js';
import {
  assertUnlockedForWrite,
  isLockedByMe,
  leaseExpiry,
  lockConflictError,
  lockSelect,
} from '../lib/locks.js';
import { prisma } from '../lib/prisma.js';
import { publishToBoard } from '../lib/realtime.js';
import {
  createCommentSchema,
  moveTaskSchema,
  updateTaskSchema,
  uuidSchema,
} from '../lib/validation.js';

export const tasksRouter = Router();
tasksRouter.use(requireAuth);

const POSITION_GAP = 1000;

tasksRouter.get('/:taskId', async (req, res) => {
  const taskId = uuidSchema.parse(req.params.taskId);
  await requireTaskAccess(taskId, req.user!.id);

  const task = await prisma.task.findUniqueOrThrow({
    where: { id: taskId },
    include: {
      ...taskInclude,
      comments: {
        orderBy: { createdAt: 'asc' },
        include: { author: { select: actorSelect } },
      },
    },
  });

  res.json({ task });
});

tasksRouter.patch('/:taskId', async (req, res) => {
  const taskId = uuidSchema.parse(req.params.taskId);
  const userId = req.user!.id;
  const existing = await requireTaskAccess(taskId, userId);

  const data = updateTaskSchema.parse(req.body);

  if (data.assigneeId) {
    const member = await prisma.boardMember.findUnique({
      where: { boardId_userId: { boardId: existing.boardId, userId: data.assigneeId } },
      select: { userId: true },
    });
    if (!member) {
      throw new AppError(400, 'INVALID_ASSIGNEE', 'Assignee must be a member of the board');
    }
  }

  const task = await prisma.$transaction(async (tx) => {
    await assertUnlockedForWrite(tx, taskId, userId);

    const updated = await tx.task.update({
      where: { id: taskId },
      data: {
        ...(data.title !== undefined ? { title: data.title } : {}),
        ...(data.description !== undefined ? { description: data.description } : {}),
        ...(data.priority !== undefined ? { priority: data.priority } : {}),
        ...(data.assigneeId !== undefined ? { assigneeId: data.assigneeId } : {}),
      },
      include: taskInclude,
    });

    await logActivity(tx, {
      boardId: existing.boardId,
      taskId,
      actorId: userId,
      action: 'task.updated',
      metadata: { title: updated.title, fields: Object.keys(data) },
    });

    return updated;
  });

  publishToBoard(existing.boardId, { type: 'task.updated', boardId: existing.boardId, task });
  res.json({ task });
});

tasksRouter.delete('/:taskId', async (req, res) => {
  const taskId = uuidSchema.parse(req.params.taskId);
  const userId = req.user!.id;
  const existing = await requireTaskAccess(taskId, userId);

  await prisma.$transaction(async (tx) => {
    await assertUnlockedForWrite(tx, taskId, userId);
    await tx.task.delete({ where: { id: taskId } });
    await logActivity(tx, {
      boardId: existing.boardId,
      actorId: userId,
      action: 'task.deleted',
      metadata: { title: existing.title },
    });
  });

  publishToBoard(existing.boardId, {
    type: 'task.deleted',
    boardId: existing.boardId,
    taskId,
  });
  res.status(204).end();
});

tasksRouter.post('/:taskId/move', async (req, res) => {
  const taskId = uuidSchema.parse(req.params.taskId);
  const userId = req.user!.id;
  const existing = await requireTaskAccess(taskId, userId);
  const { columnId, index } = moveTaskSchema.parse(req.body);

  const targetColumn = await prisma.column.findFirst({
    where: { id: columnId, boardId: existing.boardId },
    select: { id: true, name: true },
  });
  if (!targetColumn) {
    throw new AppError(400, 'INVALID_COLUMN', 'Column does not belong to this board');
  }

  const fromColumn = await prisma.column.findUnique({
    where: { id: existing.columnId },
    select: { id: true, name: true },
  });

  const task = await prisma.$transaction(async (tx) => {
    await assertUnlockedForWrite(tx, taskId, userId);

    const siblings = await tx.task.findMany({
      where: { columnId: targetColumn.id, id: { not: taskId } },
      orderBy: { position: 'asc' },
      select: { id: true, position: true },
    });

    const clampedIndex = Math.min(index, siblings.length);
    const prev = siblings[clampedIndex - 1];
    const next = siblings[clampedIndex];

    let position: number;
    if (prev && next) {
      position = (prev.position + next.position) / 2;
    } else if (prev) {
      position = prev.position + POSITION_GAP;
    } else if (next) {
      position = next.position - POSITION_GAP;
    } else {
      position = POSITION_GAP;
    }

    const updated = await tx.task.update({
      where: { id: taskId },
      data: { columnId: targetColumn.id, position },
      include: taskInclude,
    });

    await logActivity(tx, {
      boardId: existing.boardId,
      taskId,
      actorId: userId,
      action: 'task.moved',
      metadata: {
        title: updated.title,
        fromColumnId: existing.columnId,
        fromColumn: fromColumn?.name ?? null,
        toColumnId: targetColumn.id,
        toColumn: targetColumn.name,
        index: clampedIndex,
      },
    });

    return updated;
  });

  publishToBoard(existing.boardId, { type: 'task.updated', boardId: existing.boardId, task });
  res.json({ task });
});

// Atomically claim a task with a lease. The conditional UPDATE is the
// concurrency primitive: only one actor can flip an unlocked/expired task to
// their own lock; everyone else gets a 409 with the current holder.
tasksRouter.post('/:taskId/claim', async (req, res) => {
  const taskId = uuidSchema.parse(req.params.taskId);
  const userId = req.user!.id;
  const existing = await requireTaskAccess(taskId, userId);
  const now = new Date();
  const expiresAt = leaseExpiry(now);
  const renewing = isLockedByMe(existing, userId, now);

  const task = await prisma.$transaction(async (tx) => {
    const updated = await tx.task.updateMany({
      where: {
        id: taskId,
        OR: [
          { lockedById: null },
          { lockedById: userId },
          { lockExpiresAt: null },
          { lockExpiresAt: { lte: now } },
        ],
      },
      data: { lockedById: userId, lockedAt: now, lockExpiresAt: expiresAt },
    });

    if (updated.count === 0) {
      const holder = await tx.task.findUnique({ where: { id: taskId }, select: lockSelect });
      if (!holder) throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found');
      throw lockConflictError(holder);
    }

    const claimed = await tx.task.findUniqueOrThrow({
      where: { id: taskId },
      include: taskInclude,
    });

    await logActivity(tx, {
      boardId: existing.boardId,
      taskId,
      actorId: userId,
      action: renewing ? 'task.lease_renewed' : 'task.claimed',
      metadata: { title: claimed.title, lockExpiresAt: expiresAt.toISOString() },
    });

    return claimed;
  });

  publishToBoard(existing.boardId, { type: 'task.updated', boardId: existing.boardId, task });
  res.json({ task });
});

// Release the caller's lease (or clear an expired one). Another actor's active
// lease cannot be released and yields the same 409 conflict as claiming it.
tasksRouter.post('/:taskId/release', async (req, res) => {
  const taskId = uuidSchema.parse(req.params.taskId);
  const userId = req.user!.id;
  const existing = await requireTaskAccess(taskId, userId);
  const now = new Date();
  const releasing = isLockedByMe(existing, userId, now);

  const task = await prisma.$transaction(async (tx) => {
    const updated = await tx.task.updateMany({
      where: {
        id: taskId,
        OR: [
          { lockedById: null },
          { lockedById: userId },
          { lockExpiresAt: null },
          { lockExpiresAt: { lte: now } },
        ],
      },
      data: { lockedById: null, lockedAt: null, lockExpiresAt: null },
    });

    if (updated.count === 0) {
      const holder = await tx.task.findUnique({ where: { id: taskId }, select: lockSelect });
      if (!holder) throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found');
      throw lockConflictError(holder);
    }

    const released = await tx.task.findUniqueOrThrow({
      where: { id: taskId },
      include: taskInclude,
    });

    if (releasing) {
      await logActivity(tx, {
        boardId: existing.boardId,
        taskId,
        actorId: userId,
        action: 'task.released',
        metadata: { title: released.title },
      });
    }

    return released;
  });

  publishToBoard(existing.boardId, { type: 'task.updated', boardId: existing.boardId, task });
  res.json({ task });
});

tasksRouter.post('/:taskId/comments', async (req, res) => {
  const taskId = uuidSchema.parse(req.params.taskId);
  const userId = req.user!.id;
  const existing = await requireTaskAccess(taskId, userId);
  const { body } = createCommentSchema.parse(req.body);

  const { comment, commentCount } = await prisma.$transaction(async (tx) => {
    const created = await tx.comment.create({
      data: { taskId, authorId: userId, body },
      include: { author: { select: actorSelect } },
    });
    await logActivity(tx, {
      boardId: existing.boardId,
      taskId,
      actorId: userId,
      action: 'comment.created',
      metadata: { commentId: created.id },
    });
    const count = await tx.comment.count({ where: { taskId } });
    return { comment: created, commentCount: count };
  });

  publishToBoard(existing.boardId, {
    type: 'comment.created',
    boardId: existing.boardId,
    taskId,
    comment,
    commentCount,
  });
  res.status(201).json({ comment, commentCount });
});
