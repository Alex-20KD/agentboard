import { Router } from 'express';

import { requireTaskAccess } from '../lib/access.js';
import { logActivity } from '../lib/activity.js';
import { requireAuth } from '../lib/auth.js';
import { actorSelect, taskInclude } from '../lib/includes.js';
import { assertUnlockedForWrite } from '../lib/locks.js';
import { prisma } from '../lib/prisma.js';
import { publishToBoard } from '../lib/realtime.js';
import {
  addCommentForUser,
  claimTaskForUser,
  moveTaskForUser,
  releaseTaskForUser,
  updateTaskForUser,
} from '../lib/task-actions.js';
import {
  createCommentSchema,
  moveTaskSchema,
  updateTaskSchema,
  uuidSchema,
} from '../lib/validation.js';

export const tasksRouter = Router();
tasksRouter.use(requireAuth);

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
  const data = updateTaskSchema.parse(req.body);
  const task = await updateTaskForUser(taskId, req.user!.id, data);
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
  const data = moveTaskSchema.parse(req.body);
  const task = await moveTaskForUser(taskId, req.user!.id, data);
  res.json({ task });
});

// Atomically claim a task with a lease. The shared helper performs the
// conditional UPDATE so REST and the hosted MCP endpoint use one code path.
tasksRouter.post('/:taskId/claim', async (req, res) => {
  const taskId = uuidSchema.parse(req.params.taskId);
  const task = await claimTaskForUser(taskId, req.user!.id);
  res.json({ task });
});

// Release the caller's lease (or clear an expired one).
tasksRouter.post('/:taskId/release', async (req, res) => {
  const taskId = uuidSchema.parse(req.params.taskId);
  const task = await releaseTaskForUser(taskId, req.user!.id);
  res.json({ task });
});

tasksRouter.post('/:taskId/comments', async (req, res) => {
  const taskId = uuidSchema.parse(req.params.taskId);
  const { body } = createCommentSchema.parse(req.body);
  const result = await addCommentForUser(taskId, req.user!.id, body);
  res.status(201).json(result);
});
