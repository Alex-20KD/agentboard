export type UserKind = 'HUMAN' | 'AGENT';
export type Priority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
export type BoardRole = 'OWNER' | 'MEMBER';

export interface User {
  id: string;
  email: string;
  name: string;
  kind: UserKind;
  createdAt?: string;
}

export interface Actor {
  id: string;
  name: string;
  kind: UserKind;
}

export interface BoardSummary {
  id: string;
  name: string;
  description: string | null;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
  owner: Actor;
  _count: { members: number; tasks: number };
}

export interface Task {
  id: string;
  boardId: string;
  columnId: string;
  title: string;
  description: string | null;
  position: number;
  priority: Priority;
  assigneeId: string | null;
  createdById: string;
  lockedById: string | null;
  lockedAt: string | null;
  lockExpiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  assignee: Actor | null;
  createdBy: Actor;
  lockedBy: Actor | null;
  _count: { comments: number };
}

export interface Column {
  id: string;
  boardId: string;
  name: string;
  position: number;
  tasks: Task[];
}

export interface BoardMember {
  boardId: string;
  userId: string;
  role: BoardRole;
  joinedAt: string;
  user: Actor;
}

export interface BoardDetail {
  id: string;
  name: string;
  description: string | null;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
  owner: Actor;
  members: BoardMember[];
  columns: Column[];
}

export interface Comment {
  id: string;
  taskId: string;
  authorId: string;
  body: string;
  createdAt: string;
  author: Actor;
}

export interface TaskDetail extends Task {
  comments: Comment[];
}

export interface Activity {
  id: string;
  boardId: string;
  taskId: string | null;
  actorId: string;
  action: string;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  actor: Actor;
  task: { id: string; title: string } | null;
}
