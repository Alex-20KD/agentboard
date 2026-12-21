import { requireTaskAccess } from './access.js';
import { logActivity } from './activity.js';
import { AppError } from './errors.js';
import { actorSelect, taskInclude } from './includes.js';
import {
  isLockedByMe,
  leaseExpiry,
  lockConflictError,
  lockSelect,
} from './locks.js';
import { prisma } from './prisma.js';
import { publishToBoard } from './realtime.js';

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
