export type UserKind = 'HUMAN' | 'AGENT';
export type Priority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

export interface Actor {
  id: string;
  name: string;
  kind: UserKind;
}

export interface User extends Actor {
  email: string;
}

export interface BoardSummary {
  id: string;
  name: string;
  description: string | null;
  ownerId: string;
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

export interface BoardDetail {
  id: string;
  name: string;
  description: string | null;
  ownerId: string;
  owner: Actor;
  members: Array<{ boardId: string; userId: string; role: 'OWNER' | 'MEMBER'; user: Actor }>;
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

export interface CreateTaskInput {
  columnId: string;
  title: string;
  description?: string | null;
  priority?: Priority;
  assigneeId?: string | null;
}

export interface UpdateTaskInput {
  title?: string;
  description?: string | null;
  priority?: Priority;
  assigneeId?: string | null;
}

export interface MoveTaskInput {
  columnId: string;
  index: number;
}

export class AgentBoardApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AgentBoardApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface AgentBoardClientOptions {
  apiUrl?: string;
  token: string;
  fetchImpl?: typeof fetch;
}

interface RequestOptions {
  method?: string;
  body?: unknown;
}

interface ErrorEnvelope {
  error?: { code?: string; message?: string; details?: unknown };
}

/**
 * Minimal REST client for the AgentBoard API using an agent API token.
 * Shared by all MCP tools; easy to test with an injected fetch.
 */
export class AgentBoardClient {
  private readonly apiUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: AgentBoardClientOptions) {
    this.apiUrl = (options.apiUrl ?? 'http://localhost:4000').replace(/\/+$/, '');
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const method = options.method ?? 'GET';
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.apiUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/json',
          ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'unknown error';
      throw new AgentBoardApiError(
        0,
        'NETWORK_ERROR',
        `Could not reach AgentBoard at ${this.apiUrl} (${reason})`,
      );
    }

    if (res.status === 204) return undefined as T;

    const data = (await res.json().catch(() => null)) as (T & ErrorEnvelope) | null;
    if (!res.ok) {
      const envelope = data?.error;
      throw new AgentBoardApiError(
        res.status,
        envelope?.code ?? 'REQUEST_FAILED',
        envelope?.message ?? `AgentBoard API responded with status ${res.status}`,
        envelope?.details,
      );
    }

    return data as T;
  }

  async me(): Promise<{ user: User | null }> {
    return this.request('/api/auth/me');
  }

  async listBoards(): Promise<{ boards: BoardSummary[] }> {
    return this.request('/api/boards');
  }

  async getBoard(boardId: string): Promise<{ board: BoardDetail }> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}`);
  }

  async getTask(taskId: string): Promise<{ task: Task }> {
    return this.request(`/api/tasks/${encodeURIComponent(taskId)}`);
  }

  async createTask(boardId: string, input: CreateTaskInput): Promise<{ task: Task }> {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/tasks`, {
      method: 'POST',
      body: input,
    });
  }

  async updateTask(taskId: string, input: UpdateTaskInput): Promise<{ task: Task }> {
    return this.request(`/api/tasks/${encodeURIComponent(taskId)}`, {
      method: 'PATCH',
      body: input,
    });
  }

  async moveTask(taskId: string, input: MoveTaskInput): Promise<{ task: Task }> {
    return this.request(`/api/tasks/${encodeURIComponent(taskId)}/move`, {
      method: 'POST',
      body: input,
    });
  }

  async claimTask(taskId: string): Promise<{ task: Task }> {
    return this.request(`/api/tasks/${encodeURIComponent(taskId)}/claim`, { method: 'POST' });
  }

  async releaseTask(taskId: string): Promise<{ task: Task }> {
    return this.request(`/api/tasks/${encodeURIComponent(taskId)}/release`, { method: 'POST' });
  }

  async addComment(taskId: string, body: string): Promise<{ comment: Comment; commentCount: number }> {
    return this.request(`/api/tasks/${encodeURIComponent(taskId)}/comments`, {
      method: 'POST',
      body: { body },
    });
  }
}
