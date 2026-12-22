import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';

import {
  AgentBoardApiError,
  AgentBoardClient,
  type Actor,
  type BoardDetail,
  type Comment,
  type Priority,
  type Task,
} from '../src/client.js';
import { createAgentBoardMcpServer } from '../src/server.js';

const AGENT: Actor = { id: 'agent-1', name: 'Claude Agent', kind: 'AGENT' };
const OWNER: Actor = { id: 'human-1', name: 'Demo User', kind: 'HUMAN' };
const OTHER_AGENT: Actor = { id: 'agent-2', name: 'Other Agent', kind: 'AGENT' };

const ACTORS: Record<string, Actor> = {
  [AGENT.id]: AGENT,
  [OWNER.id]: OWNER,
  [OTHER_AGENT.id]: OTHER_AGENT,
};

const FUTURE = '2099-01-01T00:00:00.000Z';
const PAST = '2020-01-01T00:00:00.000Z';

function makeTask(id: string, title: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    boardId: 'board-1',
    columnId: 'col-1',
    title,
    description: null,
    position: 1000,
    priority: 'MEDIUM' as Priority,
    assigneeId: null,
    createdById: OWNER.id,
    lockedById: null,
    lockedAt: null,
    lockExpiresAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    assignee: null,
    createdBy: OWNER,
    lockedBy: null,
    _count: { comments: 0 },
    ...overrides,
  };
}

interface FakeCall {
  path: string;
  method: string;
  authorization: string | null;
  body: unknown;
}

interface FakeAgentBoard {
  boards: BoardDetail[];
  comments: Comment[];
  calls: FakeCall[];
  fetchImpl: typeof fetch;
}

function createFakeAgentBoard(): FakeAgentBoard {
  const openTask = makeTask('11111111-1111-4111-8111-111111111111', 'Write onboarding docs', {
    columnId: 'col-1',
    priority: 'HIGH',
    position: 1000,
  });
  const expiredTask = makeTask('22222222-2222-4222-8222-222222222222', 'Old lease that expired', {
    columnId: 'col-1',
    lockedById: OWNER.id,
    lockedAt: '2019-12-01T00:00:00.000Z',
    lockExpiresAt: PAST,
    lockedBy: OWNER,
    position: 2000,
  });
  const myTask = makeTask('33333333-3333-4333-8333-333333333333', 'Set up presence over WebSockets', {
    columnId: 'col-2',
    lockedById: AGENT.id,
    lockedAt: '2026-12-19T10:00:00.000Z',
    lockExpiresAt: FUTURE,
    lockedBy: AGENT,
  });
  const humanTask = makeTask('44444444-4444-4444-8444-444444444444', 'Design the data model', {
    columnId: 'col-2',
    lockedById: OWNER.id,
    lockedAt: '2026-12-19T11:00:00.000Z',
    lockExpiresAt: FUTURE,
    lockedBy: OWNER,
  });
  const doneTask = makeTask('55555555-5555-4555-8555-555555555555', 'Scaffold the monorepo', {
    columnId: 'col-3',
    priority: 'LOW',
    _count: { comments: 2 },
  });

  const boards: BoardDetail[] = [
    {
      id: 'board-1',
      name: 'AgentBoard Launch',
      description: 'Launch board',
      ownerId: OWNER.id,
      owner: OWNER,
      members: [
        { boardId: 'board-1', userId: OWNER.id, role: 'OWNER', user: OWNER },
        { boardId: 'board-1', userId: AGENT.id, role: 'MEMBER', user: AGENT },
      ],
      columns: [
        { id: 'col-1', boardId: 'board-1', name: 'To do', position: 1000, tasks: [openTask, expiredTask] },
        { id: 'col-2', boardId: 'board-1', name: 'In progress', position: 2000, tasks: [myTask, humanTask] },
        { id: 'col-3', boardId: 'board-1', name: 'Done', position: 3000, tasks: [doneTask] },
      ],
    },
  ];

  const comments: Comment[] = [];
  const calls: FakeCall[] = [];

  const json = (status: number, data: unknown) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  const findTask = (taskId: string) => {
    for (const board of boards) {
      for (const column of board.columns) {
        const task = column.tasks.find((item) => item.id === taskId);
        if (task) return { board, column, task };
      }
    }
    return null;
  };

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
    calls.push({ path: url.pathname, method, authorization: headers.get('authorization'), body });

    if (method === 'GET' && url.pathname === '/api/auth/me') {
      return json(200, { user: { ...AGENT, email: 'agent@agentboard.dev' } });
    }

    if (method === 'GET' && url.pathname === '/api/boards') {
      return json(200, {
        boards: boards.map((board) => ({
          id: board.id,
          name: board.name,
          description: board.description,
          ownerId: board.ownerId,
          _count: {
            members: board.members.length,
            tasks: board.columns.reduce((total, column) => total + column.tasks.length, 0),
          },
        })),
      });
    }

    const boardTasksMatch = url.pathname.match(/^\/api\/boards\/([^/]+)\/tasks$/);
    if (method === 'POST' && boardTasksMatch) {
      const board = boards.find((item) => item.id === boardTasksMatch[1]);
      if (!board) return json(404, { error: { code: 'BOARD_NOT_FOUND', message: 'Board not found' } });
      const payload = (body ?? {}) as {
        columnId?: string;
        title?: string;
        description?: string | null;
        priority?: Priority;
      };
      const column = board.columns.find((item) => item.id === payload.columnId);
      if (!column) {
        return json(400, { error: { code: 'INVALID_COLUMN', message: 'Column does not belong to this board' } });
      }
      const createdTask = makeTask(crypto.randomUUID(), payload.title ?? 'Untitled', {
        boardId: board.id,
        columnId: column.id,
        description: payload.description ?? null,
        priority: payload.priority ?? 'MEDIUM',
        createdById: AGENT.id,
        createdBy: AGENT,
        position: (column.tasks.at(-1)?.position ?? 0) + 1000,
      });
      column.tasks.push(createdTask);
      return json(201, { task: createdTask });
    }

    const boardMatch = url.pathname.match(/^\/api\/boards\/([^/]+)$/);
    if (method === 'GET' && boardMatch) {
      const board = boards.find((item) => item.id === boardMatch[1]);
      if (!board) return json(404, { error: { code: 'BOARD_NOT_FOUND', message: 'Board not found' } });
      return json(200, { board });
    }

    const taskMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)(?:\/(claim|release|comments|move))?$/);
    if (taskMatch) {
      const found = findTask(taskMatch[1]!);
      if (!found) {
        return json(404, { error: { code: 'TASK_NOT_FOUND', message: 'Task not found' } });
      }
      const { board, column, task } = found;
      const action = taskMatch[2];

      if (method === 'GET' && !action) {
        return json(200, { task });
      }

      const lockedByOther = () =>
        task.lockedById !== null &&
        task.lockedById !== AGENT.id &&
        task.lockExpiresAt !== null &&
        new Date(task.lockExpiresAt).getTime() > Date.now();
      const lockedResponse = () =>
        json(409, {
          error: {
            code: 'TASK_LOCKED',
            message: `Task is already claimed by ${task.lockedBy?.name ?? 'another actor'}`,
            details: {
              lockedBy: task.lockedBy,
              lockedAt: task.lockedAt,
              lockExpiresAt: task.lockExpiresAt,
            },
          },
        });

      if (method === 'PATCH' && !action) {
        if (lockedByOther()) return lockedResponse();
        const payload = (body ?? {}) as Partial<Pick<Task, 'title' | 'description' | 'priority'>>;
        if (payload.title !== undefined) task.title = payload.title;
        if (payload.description !== undefined) task.description = payload.description;
        if (payload.priority !== undefined) task.priority = payload.priority;
        return json(200, { task });
      }

      if (method === 'POST' && action === 'move') {
        if (lockedByOther()) return lockedResponse();
        const payload = body as { columnId: string; index: number };
        const target = board.columns.find((item) => item.id === payload.columnId);
        if (!target) {
          return json(400, { error: { code: 'INVALID_COLUMN', message: 'Column does not belong to this board' } });
        }
        column.tasks = column.tasks.filter((item) => item.id !== task.id);
        task.columnId = target.id;
        const index = Math.max(0, Math.min(payload.index, target.tasks.length));
        target.tasks.splice(index, 0, task);
        task.position = (index + 1) * 1000;
        return json(200, { task });
      }

      if (method === 'POST' && action === 'claim') {
        const now = new Date();
        const heldByOther =
          task.lockedById !== null &&
          task.lockedById !== AGENT.id &&
          task.lockExpiresAt !== null &&
          new Date(task.lockExpiresAt).getTime() > now.getTime();
        if (heldByOther) {
          return json(409, {
            error: {
              code: 'TASK_LOCKED',
              message: `Task is already claimed by ${task.lockedBy?.name ?? 'another actor'}`,
              details: {
                lockedBy: task.lockedBy,
                lockedAt: task.lockedAt,
                lockExpiresAt: task.lockExpiresAt,
              },
            },
          });
        }
        task.lockedById = AGENT.id;
        task.lockedBy = AGENT;
        task.lockedAt = now.toISOString();
        task.lockExpiresAt = new Date(now.getTime() + 30 * 60_000).toISOString();
        return json(200, { task });
      }

      if (method === 'POST' && action === 'release') {
        const now = new Date();
        const heldByOther =
          task.lockedById !== null &&
          task.lockedById !== AGENT.id &&
          task.lockExpiresAt !== null &&
          new Date(task.lockExpiresAt).getTime() > now.getTime();
        if (heldByOther) {
          return json(409, {
            error: {
              code: 'TASK_LOCKED',
              message: `Task is already claimed by ${task.lockedBy?.name ?? 'another actor'}`,
              details: {
                lockedBy: task.lockedBy,
                lockedAt: task.lockedAt,
                lockExpiresAt: task.lockExpiresAt,
              },
            },
          });
        }
        task.lockedById = null;
        task.lockedBy = null;
        task.lockedAt = null;
        task.lockExpiresAt = null;
        return json(200, { task });
      }

      if (method === 'POST' && action === 'comments') {
        const author = ACTORS[AGENT.id]!;
        const comment: Comment = {
          id: `comment-${comments.length + 1}`,
          taskId: task.id,
          authorId: author.id,
          body: (body as { body: string }).body,
          createdAt: new Date().toISOString(),
          author,
        };
        comments.push(comment);
        task._count.comments += 1;
        return json(201, { comment, commentCount: task._count.comments });
      }
    }

    return json(404, { error: { code: 'NOT_FOUND', message: `No fake route for ${method} ${url.pathname}` } });
  }) as typeof fetch;

  return { boards, comments, calls, fetchImpl };
}

async function connectMcp(fetchImpl: typeof fetch) {
  const client = new AgentBoardClient({
    apiUrl: 'http://agentboard.test',
    token: 'agent-test-token',
    fetchImpl,
  });
  const server = createAgentBoardMcpServer(client);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcpClient = new Client({ name: 'agentboard-test-client', version: '0.0.1' });
  await Promise.all([server.connect(serverTransport), mcpClient.connect(clientTransport)]);
  return {
    mcpClient,
    close: async () => {
      await mcpClient.close();
      await server.close();
    },
  };
}

function resultText(result: unknown): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  return content
    .filter((item) => item.type === 'text')
    .map((item) => item.text ?? '')
    .join('\n');
}

function isError(result: unknown): boolean {
  return Boolean((result as { isError?: boolean }).isError);
}

describe('AgentBoard MCP server', () => {
  it('lists the coordination and card tracking tools and forwards the agent bearer token', async () => {
    const fake = createFakeAgentBoard();
    const { mcpClient, close } = await connectMcp(fake.fetchImpl);
    try {
      const tools = await mcpClient.listTools();
      expect(tools.tools.map((tool) => tool.name).sort()).toEqual([
        'claim_task',
        'list_active_work',
        'list_boards',
        'release_task',
        'send_message',
        'track_task',
      ]);

      const result = await mcpClient.callTool({ name: 'list_active_work', arguments: {} });
      expect(isError(result)).toBe(false);
      expect(fake.calls.length).toBeGreaterThan(0);
      expect(fake.calls.every((call) => call.authorization === 'Bearer agent-test-token')).toBe(true);
    } finally {
      await close();
    }
  });

  it('list_active_work separates active leases from open tasks and marks the caller', async () => {
    const fake = createFakeAgentBoard();
    const { mcpClient, close } = await connectMcp(fake.fetchImpl);
    try {
      const result = await mcpClient.callTool({ name: 'list_active_work', arguments: {} });
      const text = resultText(result);

      expect(text).toContain('Active leases (2):');
      expect(text).toContain('"Set up presence over WebSockets" [MEDIUM]');
      expect(text).toContain('claimed by Claude Agent (AI agent, you)');
      expect(text).toContain('"Design the data model" [MEDIUM]');
      expect(text).toContain('claimed by Demo User (human)');
      expect(text).toContain('Open tasks (3):');
      expect(text).toContain('"Write onboarding docs" [HIGH]');
      // An expired lease is shown as open, not active.
      expect(text).toContain('"Old lease that expired" [MEDIUM]');
      expect(text).toContain('taskId: 11111111-1111-4111-8111-111111111111');
      expect(text).toContain('taskId: 44444444-4444-4444-8444-444444444444');

      const leasesOnly = await mcpClient.callTool({
        name: 'list_active_work',
        arguments: { includeOpen: false },
      });
      const leasesText = resultText(leasesOnly);
      expect(leasesText).toContain('Active leases (2):');
      expect(leasesText).not.toContain('Open tasks');

      const missingBoard = await mcpClient.callTool({
        name: 'list_active_work',
        arguments: { boardId: '00000000-0000-4000-8000-000000000000' },
      });
      expect(isError(missingBoard)).toBe(true);
      expect(resultText(missingBoard)).toContain('not a member');
    } finally {
      await close();
    }
  });

  it('claim_task claims open tasks, renews own leases and reports conflicts with the holder', async () => {
    const fake = createFakeAgentBoard();
    const { mcpClient, close } = await connectMcp(fake.fetchImpl);
    try {
      const claimed = await mcpClient.callTool({
        name: 'claim_task',
        arguments: { taskId: '11111111-1111-4111-8111-111111111111' },
      });
      expect(isError(claimed)).toBe(false);
      expect(resultText(claimed)).toContain('Claimed "Write onboarding docs"');
      expect(resultText(claimed)).toContain('Lease expires at:');

      const openTask = fake.boards[0]!.columns[0]!.tasks[0]!;
      expect(openTask.lockedById).toBe(AGENT.id);
      expect(openTask.lockExpiresAt).toBeTruthy();

      // Renewing your own lease succeeds.
      const renewed = await mcpClient.callTool({
        name: 'claim_task',
        arguments: { taskId: '11111111-1111-4111-8111-111111111111' },
      });
      expect(isError(renewed)).toBe(false);

      // A lease held by a human yields a readable conflict including holder and expiry.
      const conflict = await mcpClient.callTool({
        name: 'claim_task',
        arguments: { taskId: '44444444-4444-4444-8444-444444444444' },
      });
      expect(isError(conflict)).toBe(true);
      expect(resultText(conflict)).toContain('TASK_LOCKED');
      expect(resultText(conflict)).toContain('Demo User (human)');
      expect(resultText(conflict)).toContain(FUTURE);

      // An expired lease can be taken over.
      const takeover = await mcpClient.callTool({
        name: 'claim_task',
        arguments: { taskId: '22222222-2222-4222-8222-222222222222' },
      });
      expect(isError(takeover)).toBe(false);
      expect(fake.boards[0]!.columns[0]!.tasks[1]!.lockedById).toBe(AGENT.id);

      const missing = await mcpClient.callTool({
        name: 'claim_task',
        arguments: { taskId: '00000000-0000-4000-8000-000000000001' },
      });
      expect(isError(missing)).toBe(true);
      expect(resultText(missing)).toContain('TASK_NOT_FOUND');
    } finally {
      await close();
    }
  });

  it('release_task frees own leases, is idempotent on free tasks and refuses foreign leases', async () => {
    const fake = createFakeAgentBoard();
    const { mcpClient, close } = await connectMcp(fake.fetchImpl);
    try {
      const released = await mcpClient.callTool({
        name: 'release_task',
        arguments: { taskId: '33333333-3333-4333-8333-333333333333' },
      });
      expect(isError(released)).toBe(false);
      expect(resultText(released)).toContain('Released "Set up presence over WebSockets"');
      expect(fake.boards[0]!.columns[1]!.tasks[0]!.lockedById).toBeNull();

      const idempotent = await mcpClient.callTool({
        name: 'release_task',
        arguments: { taskId: '11111111-1111-4111-8111-111111111111' },
      });
      expect(isError(idempotent)).toBe(false);

      const foreign = await mcpClient.callTool({
        name: 'release_task',
        arguments: { taskId: '44444444-4444-4444-8444-444444444444' },
      });
      expect(isError(foreign)).toBe(true);
      expect(resultText(foreign)).toContain('TASK_LOCKED');
      expect(resultText(foreign)).toContain('Demo User');
      expect(fake.boards[0]!.columns[1]!.tasks[1]!.lockedById).toBe(OWNER.id);
    } finally {
      await close();
    }
  });

  it('send_message posts a task comment even when someone else holds the lease', async () => {
    const fake = createFakeAgentBoard();
    const { mcpClient, close } = await connectMcp(fake.fetchImpl);
    try {
      const result = await mcpClient.callTool({
        name: 'send_message',
        arguments: { taskId: '44444444-4444-4444-8444-444444444444', message: 'I can review the API shape once you release it.' },
      });
      expect(isError(result)).toBe(false);
      const text = resultText(result);
      expect(text).toContain('Message sent on task 44444444-4444-4444-8444-444444444444 as Claude Agent');
      expect(text).toContain('commentId: comment-1');
      expect(text).toContain('commentCount: 1');

      expect(fake.comments).toHaveLength(1);
      expect(fake.comments[0]).toMatchObject({
        taskId: '44444444-4444-4444-8444-444444444444',
        authorId: AGENT.id,
        body: 'I can review the API shape once you release it.',
      });
      const call = fake.calls.find((item) => item.path === '/api/tasks/44444444-4444-4444-8444-444444444444/comments');
      expect(call).toMatchObject({
        method: 'POST',
        body: { body: 'I can review the API shape once you release it.' },
      });

      const missing = await mcpClient.callTool({
        name: 'send_message',
        arguments: { taskId: '00000000-0000-4000-8000-000000000009', message: 'Hello?' },
      });
      expect(isError(missing)).toBe(true);
      expect(resultText(missing)).toContain('TASK_NOT_FOUND');
    } finally {
      await close();
    }
  });

  it('list_boards shows accessible boards with columns and task counts', async () => {
    const fake = createFakeAgentBoard();
    const { mcpClient, close } = await connectMcp(fake.fetchImpl);
    try {
      const result = await mcpClient.callTool({ name: 'list_boards', arguments: {} });
      expect(isError(result)).toBe(false);
      const text = resultText(result);
      expect(text).toContain('Boards you can access (1):');
      expect(text).toContain('"AgentBoard Launch"');
      expect(text).toContain('boardId: board-1');
      expect(text).toContain('To do (2), In progress (2), Done (1)');
    } finally {
      await close();
    }
  });

  it('track_task creates in To do, moves through columns, comments and is idempotent', async () => {
    const fake = createFakeAgentBoard();
    const { mcpClient, close } = await connectMcp(fake.fetchImpl);
    try {
      // Single board and no column -> defaults to "To do" on the only board.
      const created = await mcpClient.callTool({
        name: 'track_task',
        arguments: {
          title: 'Add billing export',
          description: 'CSV export per workspace',
          priority: 'HIGH',
        },
      });
      expect(isError(created)).toBe(false);
      const createdText = resultText(created);
      expect(createdText).toContain(
        'Created "Add billing export" in "AgentBoard Launch" / "To do" (priority HIGH).',
      );
      const taskIdMatch = createdText.match(/taskId: ([0-9a-f-]+)/);
      expect(taskIdMatch).not.toBeNull();
      const taskId = taskIdMatch![1]!;

      const toDo = fake.boards[0]!.columns[0]!;
      const createdTask = toDo.tasks.find((task) => task.id === taskId);
      expect(createdTask).toMatchObject({
        title: 'Add billing export',
        description: 'CSV export per workspace',
        priority: 'HIGH',
        createdById: AGENT.id,
      });

      // Move with taskId and an alias ("in_progress" -> "In progress").
      const started = await mcpClient.callTool({
        name: 'track_task',
        arguments: { taskId, column: 'in_progress' },
      });
      expect(isError(started)).toBe(false);
      expect(resultText(started)).toContain(
        'Moved "Add billing export" from "To do" to "In progress" on board "AgentBoard Launch".',
      );
      const inProgress = fake.boards[0]!.columns[1]!;
      expect(inProgress.tasks.at(-1)?.id).toBe(taskId);

      // Find by title, move to Done and add a summary comment in one call.
      const done = await mcpClient.callTool({
        name: 'track_task',
        arguments: {
          title: 'Add billing export',
          column: 'Done',
          message: 'Implemented, tested and deployed.',
        },
      });
      expect(isError(done)).toBe(false);
      const doneText = resultText(done);
      expect(doneText).toContain('Moved "Add billing export" from "In progress" to "Done"');
      expect(doneText).toContain('Comment posted.');
      expect(fake.comments).toHaveLength(1);
      expect(fake.comments[0]).toMatchObject({
        taskId,
        authorId: AGENT.id,
        body: 'Implemented, tested and deployed.',
      });

      // Repeating the same call is idempotent: no duplicate card or comment.
      const taskCountBefore = fake.boards[0]!.columns.reduce((total, col) => total + col.tasks.length, 0);
      const repeat = await mcpClient.callTool({
        name: 'track_task',
        arguments: { title: 'Add billing export', column: 'done' },
      });
      expect(isError(repeat)).toBe(false);
      expect(resultText(repeat)).toContain('already in "Done"');
      expect(
        fake.boards[0]!.columns.reduce((total, col) => total + col.tasks.length, 0),
      ).toBe(taskCountBefore);
      expect(fake.comments).toHaveLength(1);

      // Update fields by taskId without moving.
      const updated = await mcpClient.callTool({
        name: 'track_task',
        arguments: { taskId, description: 'CSV and JSON exports', priority: 'MEDIUM' },
      });
      expect(isError(updated)).toBe(false);
      expect(resultText(updated)).toContain('Updated description, priority');
      const stored = fake.boards[0]!.columns[2]!.tasks.find((task) => task.id === taskId);
      expect(stored).toMatchObject({ description: 'CSV and JSON exports', priority: 'MEDIUM' });
    } finally {
      await close();
    }
  });

  it('track_task reports actionable errors and respects foreign leases', async () => {
    const fake = createFakeAgentBoard();
    const { mcpClient, close } = await connectMcp(fake.fetchImpl);
    try {
      const missing = await mcpClient.callTool({ name: 'track_task', arguments: {} });
      expect(isError(missing)).toBe(true);
      expect(resultText(missing)).toContain('Provide "title"');

      const unknownBoard = await mcpClient.callTool({
        name: 'track_task',
        arguments: { board: 'Other project', title: 'Something' },
      });
      expect(isError(unknownBoard)).toBe(true);
      expect(resultText(unknownBoard)).toContain('Board "Other project" was not found');
      expect(resultText(unknownBoard)).toContain('Boards you can access: "AgentBoard Launch"');

      const unknownColumn = await mcpClient.callTool({
        name: 'track_task',
        arguments: { title: 'Something', column: 'Blocked' },
      });
      expect(isError(unknownColumn)).toBe(true);
      expect(resultText(unknownColumn)).toContain('Column "Blocked" was not found');
      expect(resultText(unknownColumn)).toContain('"To do"');

      const locked = await mcpClient.callTool({
        name: 'track_task',
        arguments: { title: 'Design the data model', column: 'Done' },
      });
      expect(isError(locked)).toBe(true);
      expect(resultText(locked)).toContain('TASK_LOCKED');
      expect(resultText(locked)).toContain('Demo User (human)');
    } finally {
      await close();
    }
  });
});

describe('AgentBoardClient', () => {
  it('wraps API error envelopes and network failures in AgentBoardApiError', async () => {
    const errorFetch = (async () =>
      new Response(
        JSON.stringify({ error: { code: 'TASK_LOCKED', message: 'Task is already claimed', details: { x: 1 } } }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;
    const client = new AgentBoardClient({ token: 't', fetchImpl: errorFetch });
    await expect(client.claimTask('task-1')).rejects.toMatchObject({
      name: 'AgentBoardApiError',
      status: 409,
      code: 'TASK_LOCKED',
      message: 'Task is already claimed',
      details: { x: 1 },
    });

    const offlineFetch = (async () => {
      throw new Error('connect ECONNREFUSED');
    }) as typeof fetch;
    const offline = new AgentBoardClient({ token: 't', apiUrl: 'http://127.0.0.1:1/', fetchImpl: offlineFetch });
    await expect(offline.listBoards()).rejects.toMatchObject({
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'Could not reach AgentBoard at http://127.0.0.1:1 (connect ECONNREFUSED)',
    });
    await expect(offline.listBoards()).rejects.toBeInstanceOf(AgentBoardApiError);
  });
});
