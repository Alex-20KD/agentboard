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

export interface PresenceViewer {
  connectionId: string;
  user: Actor;
  taskId: string | null;
}

export interface BoardAgent {
  id: string;
  name: string;
  email: string;
  createdAt: string;
  joinedAt: string;
}

export type ColumnPayload = Omit<Column, 'tasks'>;

export type BoardEvent =
  | { type: 'task.created'; boardId: string; task: Task }
  | { type: 'task.updated'; boardId: string; task: Task }
  | { type: 'task.deleted'; boardId: string; taskId: string }
  | {
      type: 'comment.created';
      boardId: string;
      taskId: string;
      comment: Comment;
      commentCount: number;
    }
  | { type: 'column.created'; boardId: string; column: ColumnPayload }
  | { type: 'column.updated'; boardId: string; column: ColumnPayload }
  | { type: 'column.deleted'; boardId: string; columnId: string }
  | {
      type: 'board.updated';
      boardId: string;
      board: { id: string; name: string; description: string | null };
    }
  | { type: 'board.member_added'; boardId: string; member: BoardMember }
  | { type: 'board.member_removed'; boardId: string; userId: string }
  | { type: 'board.deleted'; boardId: string };
