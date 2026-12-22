import type { AgentBoardToolClient } from '@agentboard/mcp/server';

import { requireBoardAccess, requireTaskAccess } from './access.js';
import type { AuthUser } from './auth.js';
import { AppError } from './errors.js';
import { actorSelect, boardDetailInclude, taskInclude } from './includes.js';
import { prisma } from './prisma.js';
import {
  addCommentForUser,
  claimTaskForUser,
  createTaskForUser,
  moveTaskForUser,
  releaseTaskForUser,
  updateTaskForUser,
} from './task-actions.js';

function toJson<T>(value: unknown): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Backs the hosted `/mcp` endpoint with direct database/service calls instead
 * of looping back through HTTP, while keeping the same tool contract as the
 * stdio MCP server's REST client.
 */
export function createAgentBoardToolClient(user: AuthUser): AgentBoardToolClient {
  return {
    async me() {
      return {
        user: { id: user.id, email: user.email, name: user.name, kind: user.kind },
      };
    },

    async listBoards() {
      const boards = await prisma.board.findMany({
        where: { members: { some: { userId: user.id } } },
        orderBy: { updatedAt: 'desc' },
        include: {
          owner: { select: actorSelect },
          _count: { select: { members: true, tasks: true } },
        },
      });
      return toJson({ boards });
    },

    async getBoard(boardId: string) {
      await requireBoardAccess(boardId, user.id);
      const board = await prisma.board.findUnique({
        where: { id: boardId },
        include: boardDetailInclude,
      });
      if (!board) throw new AppError(404, 'BOARD_NOT_FOUND', 'Board not found');
      return toJson({ board });
    },

    async getTask(taskId: string) {
      await requireTaskAccess(taskId, user.id);
      const task = await prisma.task.findUniqueOrThrow({
        where: { id: taskId },
        include: taskInclude,
      });
      return toJson({ task });
    },

    async createTask(boardId, input) {
      return toJson({ task: await createTaskForUser(boardId, user.id, input) });
    },

    async updateTask(taskId, input) {
      return toJson({ task: await updateTaskForUser(taskId, user.id, input) });
    },

    async moveTask(taskId, input) {
      return toJson({ task: await moveTaskForUser(taskId, user.id, input) });
    },

    async claimTask(taskId: string) {
      return toJson({ task: await claimTaskForUser(taskId, user.id) });
    },

    async releaseTask(taskId: string) {
      return toJson({ task: await releaseTaskForUser(taskId, user.id) });
    },

    async addComment(taskId: string, body: string) {
      return toJson(await addCommentForUser(taskId, user.id, body));
    },
  };
}
