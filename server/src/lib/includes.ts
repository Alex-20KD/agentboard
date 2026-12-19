import type { Prisma } from '../generated/prisma/client.js';

export const actorSelect = { id: true, name: true, kind: true } as const;

export const taskInclude = {
  assignee: { select: actorSelect },
  createdBy: { select: actorSelect },
  lockedBy: { select: actorSelect },
  _count: { select: { comments: true } },
} satisfies Prisma.TaskInclude;

export const boardDetailInclude = {
  owner: { select: actorSelect },
  members: {
    orderBy: { joinedAt: 'asc' },
    include: { user: { select: actorSelect } },
  },
  columns: {
    orderBy: { position: 'asc' },
    include: {
      tasks: {
        orderBy: { position: 'asc' },
        include: taskInclude,
      },
    },
  },
} satisfies Prisma.BoardInclude;
