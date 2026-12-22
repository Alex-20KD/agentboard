import type { z } from 'zod';

import { requireBoardAccess, requireTaskAccess } from './access.js';
import { logActivity } from './activity.js';
import { AppError } from './errors.js';
import { actorSelect, taskInclude } from './includes.js';
import {
  assertUnlockedForWrite,
  isLockedByMe,
  leaseExpiry,
  lockConflictError,
  lockSelect,
} from './locks.js';
import { prisma } from './prisma.js';
import { publishToBoard } from './realtime.js';
import type { createTaskSchema, moveTaskSchema, updateTaskSchema } from './validation.js';

export type CreateTaskInput = z.infer<typeof createTaskSchema>;
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;
export type MoveTaskInput = z.infer<typeof moveTaskSchema>;

const POSITION_GAP = 1000;

/**
 * Creates a task in a board column. Shared by the REST route and the hosted
 * MCP endpoint so both paths apply the same permissions, activity log and
 * realtime event.
 */
export async function createTaskForUser(boardId: string, userId: string, data: CreateTaskInput) {
  await requireBoardAccess(boardId, userId);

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
        position: (last?.position ?? 0) + POSITION_GAP,
      },
      include: taskInclude,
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
  return task;
}

/** Updates a task's fields; shared by REST `PATCH /tasks/:id` and hosted MCP. */
export async function updateTaskForUser(taskId: string, userId: string, data: UpdateTaskInput) {
  const existing = await requireTaskAccess(taskId, userId);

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
  return task;
}

/** Moves a task to a column/index; shared by REST `POST /tasks/:id/move` and hosted MCP. */
export async function moveTaskForUser(taskId: string, userId: string, input: MoveTaskInput) {
  const existing = await requireTaskAccess(taskId, userId);
  const { columnId, index } = input;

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
  return task;
}

/**
 * Atomically claims a task with a lease. Shared by the REST route and the
 * hosted MCP endpoint so both paths produce identical leases, activity and
 * realtime events.
 */
export async function claimTaskForUser(taskId: string, userId: string) {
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
  return task;
}

/**
 * Releases the caller's lease (or clears an expired one). Another actor's
 * active lease cannot be released and yields the same 409 conflict as claiming.
 */
export async function releaseTaskForUser(taskId: string, userId: string) {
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
  return task;
}

export async function addCommentForUser(taskId: string, userId: string, body: string) {
  const existing = await requireTaskAccess(taskId, userId);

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

  return { comment, commentCount };
}
