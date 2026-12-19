import type { Prisma } from '../generated/prisma/client.js';
import { AppError } from './errors.js';
import { env } from './env.js';

interface LockInfo {
  lockedById: string | null;
  lockedAt?: Date | null;
  lockExpiresAt: Date | null;
  lockedBy?: { id: string; name: string; kind: string } | null;
}

/** True when another actor holds a non-expired lease on the task. */
export function isLockedByOther(task: LockInfo, userId: string, now = new Date()): boolean {
  if (!task.lockedById || task.lockedById === userId) return false;
  if (!task.lockExpiresAt) return false;
  return task.lockExpiresAt.getTime() > now.getTime();
}

export function isLockedByMe(task: LockInfo, userId: string, now = new Date()): boolean {
  if (task.lockedById !== userId) return false;
  if (!task.lockExpiresAt) return false;
  return task.lockExpiresAt.getTime() > now.getTime();
}

export function leaseExpiry(now = new Date()): Date {
  return new Date(now.getTime() + env.LOCK_TTL_MINUTES * 60_000);
}

export function lockConflictError(buffer: LockInfo): AppError {
  const holder = buffer.lockedBy ?? null;
  return new AppError(
    409,
    'TASK_LOCKED',
    `Task is already claimed by ${holder?.name ?? 'another actor'}`,
    {
      lockedBy: holder,
      lockedAt: buffer.lockedAt ?? null,
      lockExpiresAt: buffer.lockExpiresAt,
    },
  );
}

const lockSelect = {
  lockedById: true,
  lockedAt: true,
  lockExpiresAt: true,
  lockedBy: { select: { id: true, name: true, kind: true } },
} satisfies Prisma.TaskSelect;

/**
 * Re-reads the task inside a transaction and throws 409 if another actor holds
 * an active lease. Returns the lock snapshot for callers that need it.
 */
export async function assertUnlockedForWrite(
  db: Pick<Prisma.TransactionClient, 'task'>,
  taskId: string,
  userId: string,
  now = new Date(),
) {
  const fresh = await db.task.findUnique({
    where: { id: taskId },
    select: lockSelect,
  });

  if (!fresh) {
    throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found');
  }

  if (isLockedByOther(fresh, userId, now)) {
    throw lockConflictError(fresh);
  }

  return fresh;
}

export { lockSelect };
