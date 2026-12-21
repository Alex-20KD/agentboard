import type { BoardRole } from '../generated/prisma/enums.js';
import { AppError } from './errors.js';
import { prisma } from './prisma.js';

export interface BoardAccess {
  boardId: string;
  role: BoardRole;
  ownerId: string;
}

/**
 * Verifies the user belongs to the board. Returns 404 when the board does not
 * exist or the user is not a member, so board ids cannot be probed.
 */
export async function requireBoardAccess(boardId: string, userId: string): Promise<BoardAccess> {
  const membership = await prisma.boardMember.findUnique({
    where: { boardId_userId: { boardId, userId } },
    select: { role: true, board: { select: { id: true, ownerId: true } } },
  });

  if (!membership) {
    throw new AppError(404, 'BOARD_NOT_FOUND', 'Board not found');
  }

  return { boardId: membership.board.id, role: membership.role, ownerId: membership.board.ownerId };
}

export async function requireBoardOwner(boardId: string, userId: string): Promise<BoardAccess> {
  const access = await requireBoardAccess(boardId, userId);
  if (access.role !== 'OWNER' || access.ownerId !== userId) {
    throw new AppError(403, 'FORBIDDEN', 'Only the board owner can manage AI agents');
  }
  return access;
}

export async function requireTaskAccess(taskId: string, userId: string) {
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: {
      id: true,
      boardId: true,
      columnId: true,
      title: true,
      lockedById: true,
      lockedAt: true,
      lockExpiresAt: true,
      lockedBy: { select: { id: true, name: true, kind: true } },
    },
  });

  if (!task) {
    throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found');
  }

  await requireBoardAccess(task.boardId, userId);
  return task;
}

export type TaskAccess = Awaited<ReturnType<typeof requireTaskAccess>>;
