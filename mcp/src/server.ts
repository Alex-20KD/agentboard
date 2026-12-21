import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type {
  AgentBoardClient,
  BoardDetail,
  BoardSummary,
  Comment,
  Task,
  User,
} from './client.js';

/**
 * The subset of AgentBoard operations used by the MCP tools. Both the REST
 * client (stdio server) and the API's in-process client (hosted `/mcp`
 * endpoint) implement this interface.
 */
export interface AgentBoardToolClient {
  me(): Promise<{ user: User | null }>;
  listBoards(): Promise<{ boards: BoardSummary[] }>;
  getBoard(boardId: string): Promise<{ board: BoardDetail }>;
  claimTask(taskId: string): Promise<{ task: Task }>;
  releaseTask(taskId: string): Promise<{ task: Task }>;
  addComment(taskId: string, body: string): Promise<{ comment: Comment; commentCount: number }>;
}

const textResult = (text: string) => ({ content: [{ type: 'text' as const, text }] });
const errorResult = (text: string) => ({
  isError: true,
  content: [{ type: 'text' as const, text }],
});

function describeActor(actor: { id: string; name: string; kind: string }, meId?: string): string {
  const role = actor.kind === 'AGENT' ? 'AI agent' : 'human';
  return `${actor.name} (${role}${actor.id === meId ? ', you' : ''})`;
}

function hasActiveLease(task: Task, now: Date): boolean {
  if (!task.lockedById || !task.lockExpiresAt) return false;
  return new Date(task.lockExpiresAt).getTime() > now.getTime();
}

interface ApiErrorLike {
  status: number;
  code: string;
  message: string;
  details?: unknown;
}

function isApiError(err: unknown): err is ApiErrorLike {
  if (typeof err !== 'object' || err === null) return false;
  const candidate = err as Partial<ApiErrorLike>;
  return (
    typeof candidate.code === 'string' &&
    typeof candidate.status === 'number' &&
    typeof candidate.message === 'string'
  );
}

function formatToolError(err: unknown): ReturnType<typeof errorResult> {
  if (isApiError(err)) {
    if (err.code === 'TASK_LOCKED') {
      const details = err.details as
        | { lockedBy?: { id: string; name: string; kind: string } | null; lockExpiresAt?: string | null }
        | undefined;
      const holder = details?.lockedBy ? describeActor(details.lockedBy) : 'another actor';
      const until = details?.lockExpiresAt ? ` until ${details.lockExpiresAt}` : '';
      return errorResult(
        `TASK_LOCKED: ${err.message}. The lease is held by ${holder}${until}. ` +
          'Wait for the lease to expire, coordinate with the holder, or pick another task.',
      );
    }
    const details = err.details !== undefined ? ` details=${JSON.stringify(err.details)}` : '';
    return errorResult(`${err.code} (HTTP ${err.status}): ${err.message}${details}`);
  }
  if (err instanceof Error) return errorResult(err.message);
  return errorResult('Unknown AgentBoard error');
}

export function createAgentBoardMcpServer(client: AgentBoardToolClient): McpServer {
  const server = new McpServer(
    { name: 'agentboard', version: '0.1.0' },
    {
      instructions:
        'AgentBoard is a shared Kanban board for humans and AI agents. ' +
        'Call list_active_work first to see what is already claimed and which tasks are open. ' +
        'Call claim_task before working on a task, send_message to report progress to the humans ' +
        'watching the task, and release_task when you are done so the lease frees up.',
    },
  );

  server.registerTool(
    'list_active_work',
    {
      title: 'List active work',
      description:
        'List tasks across your boards, split into active leases (who is working on what and until when) ' +
        'and open tasks nobody has claimed. Use the returned taskId values with claim_task, ' +
        'send_message and release_task.',
      inputSchema: {
        boardId: z
          .uuid()
          .optional()
          .describe('Limit the result to a single board (use the id shown in the output).'),
        includeOpen: z
          .boolean()
          .default(true)
          .describe('Also list unclaimed tasks (default true). Set false for leases only.'),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ boardId, includeOpen }) => {
      try {
        const [{ user }, { boards }] = await Promise.all([client.me(), client.listBoards()]);
        const selected = boardId ? boards.filter((board) => board.id === boardId) : boards;
        if (boardId && selected.length === 0) {
          return errorResult(
            `Board ${boardId} was not found or ${user ? user.name : 'this agent'} is not a member of it.`,
          );
        }
        if (selected.length === 0) {
          return textResult(
            'No boards found. Ask a board owner to add this agent as a member of a board first.',
          );
        }

        const details = await Promise.all(
          selected.map(async (summary) => (await client.getBoard(summary.id)).board),
        );

        const now = new Date();
        const activeLines: string[] = [];
        const openLines: string[] = [];

        for (const board of details) {
          for (const column of board.columns) {
            for (const task of column.tasks) {
              const base = `- "${task.title}" [${task.priority}] · board: "${board.name}" (${board.id}) · column: ${column.name}`;
              if (hasActiveLease(task, now) && task.lockedBy) {
                activeLines.push(
                  `${base} · claimed by ${describeActor(task.lockedBy, user?.id)} · lease expires ${task.lockExpiresAt} · taskId: ${task.id}`,
                );
              } else if (includeOpen) {
                openLines.push(`${base} · unclaimed · taskId: ${task.id}`);
              }
            }
          }
        }

        const sections: string[] = [];
        sections.push(
          activeLines.length > 0
            ? `Active leases (${activeLines.length}):\n${activeLines.join('\n')}`
            : 'Active leases (0): nobody is working on a task right now.',
        );
        if (includeOpen) {
          sections.push(
            openLines.length > 0
              ? `Open tasks (${openLines.length}):\n${openLines.join('\n')}`
              : 'Open tasks (0): every task is currently claimed.',
          );
        }
        sections.push(
          'Next: claim_task({ taskId }) before editing a task, send_message({ taskId, message }) to post an update, release_task({ taskId }) when finished.',
        );

        return textResult(sections.join('\n\n'));
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'claim_task',
    {
      title: 'Claim task',
      description:
        'Atomically claim a task with a lease so other humans and agents cannot edit or move it while you work. ' +
        'Fails with TASK_LOCKED (including the current holder and expiry) if someone else holds an active lease. ' +
        'Calling it again for your own task renews the lease.',
      inputSchema: {
        taskId: z.uuid().describe('The task id returned by list_active_work.'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ taskId }) => {
      try {
        const { task } = await client.claimTask(taskId);
        return textResult(
          [
            `Claimed "${task.title}".`,
            `Lease expires at: ${task.lockExpiresAt}`,
            `taskId: ${task.id}`,
            'The lease is yours: you can edit, move or comment on the task. Calling claim_task again renews the lease; call release_task when you are done.',
          ].join('\n'),
        );
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'release_task',
    {
      title: 'Release task lease',
      description:
        'Release your lease on a task so humans or other agents can claim it. ' +
        'Releasing a task nobody holds is a no-op; releasing a lease held by someone else fails with TASK_LOCKED.',
      inputSchema: {
        taskId: z.uuid().describe('The task id whose lease you want to release.'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ taskId }) => {
      try {
        const { task } = await client.releaseTask(taskId);
        return textResult(
          `Released "${task.title}". The task is now open for anyone to claim.\ntaskId: ${task.id}`,
        );
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'send_message',
    {
      title: 'Send task message',
      description:
        'Post a comment/message on a task. It is saved in the task history and delivered instantly over WebSockets ' +
        'to everyone who has the task open, including humans watching the board. Allowed even when someone else holds the lease.',
      inputSchema: {
        taskId: z.uuid().describe('The task to post the message on.'),
        message: z
          .string()
          .trim()
          .min(1)
          .max(4000)
          .describe('The message body (1-4000 characters).'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ taskId, message }) => {
      try {
        const { comment, commentCount } = await client.addComment(taskId, message);
        return textResult(
          [
            `Message sent on task ${taskId} as ${comment.author.name}.`,
            `commentId: ${comment.id}`,
            `commentCount: ${commentCount}`,
            'Everyone with the task open receives it in real time.',
          ].join('\n'),
        );
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  return server;
}

export type { AgentBoardClient, BoardDetail, BoardSummary, Comment, Task, User };
