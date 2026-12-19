import type { Prisma } from '../generated/prisma/client.js';

type Db = Prisma.TransactionClient | { activityLog: Prisma.TransactionClient['activityLog'] };

export interface ActivityInput {
  boardId: string;
  taskId?: string | null;
  actorId: string;
  action: string;
  metadata?: Prisma.InputJsonValue;
}

export function logActivity(db: Db, input: ActivityInput) {
  return db.activityLog.create({
    data: {
      boardId: input.boardId,
      taskId: input.taskId ?? null,
      actorId: input.actorId,
      action: input.action,
      metadata: input.metadata,
    },
  });
}
