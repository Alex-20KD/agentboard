import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type {
  AgentBoardClient,
  BoardDetail,
  BoardSummary,
  Comment,
  CreateTaskInput,
  MoveTaskInput,
  Task,
  UpdateTaskInput,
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
  getTask(taskId: string): Promise<{ task: Task }>;
  createTask(boardId: string, input: CreateTaskInput): Promise<{ task: Task }>;
  updateTask(taskId: string, input: UpdateTaskInput): Promise<{ task: Task }>;
  moveTask(taskId: string, input: MoveTaskInput): Promise<{ task: Task }>;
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

function normalizeLabel(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
}

const COLUMN_ALIASES: Record<string, string> = {
  todo: 'to do',
  'por hacer': 'to do',
  pendiente: 'to do',
  doing: 'in progress',
  'en progreso': 'in progress',
  'en curso': 'in progress',
  completed: 'done',
  complete: 'done',
  hecho: 'done',
  completado: 'done',
  finalizado: 'done',
};

function findBoardSummary(boards: BoardSummary[], raw: string): BoardSummary | null {
  const trimmed = raw.trim();
  const byId = boards.find((board) => board.id === trimmed);
  if (byId) return byId;
  const wanted = normalizeLabel(trimmed);
  return boards.find((board) => normalizeLabel(board.name) === wanted) ?? null;
}

function boardListText(boards: BoardSummary[]): string {
  return boards.length > 0
    ? boards.map((board) => `"${board.name}" (${board.id})`).join(', ')
    : 'none';
}

function resolveColumn(
  board: BoardDetail,
  raw: string,
): { column?: BoardDetail['columns'][number]; error?: string } {
  const trimmed = raw.trim();
  const byId = board.columns.find((column) => column.id === trimmed);
  if (byId) return { column: byId };

  const wanted = normalizeLabel(trimmed);
  const direct = board.columns.find((column) => normalizeLabel(column.name) === wanted);
  if (direct) return { column: direct };

  const canonical = COLUMN_ALIASES[wanted];
  if (canonical) {
    const aliasMatch = board.columns.find((column) => normalizeLabel(column.name) === canonical);
    if (aliasMatch) return { column: aliasMatch };
  }

  return {
    error:
      `Column "${raw}" was not found on board "${board.name}". Available columns: ` +
      `${board.columns.map((column) => `"${column.name}" (${column.id})`).join(', ')}.`,
  };
}

export function createAgentBoardMcpServer(client: AgentBoardToolClient): McpServer {
  const server = new McpServer(
    { name: 'agentboard', version: '0.1.0' },
    {
      instructions:
        'AgentBoard is a shared Kanban board for humans and AI agents. ' +
        'When a human asks you to do work on a project, keep its board in sync: call list_boards ' +
        'to find the matching board, create the card in "To do" with track_task, move it to ' +
        '"In progress" when you start, and move it to "Done" with a short summary message when ' +
        'finished. Call list_active_work to see what is already claimed and which tasks are open. ' +
        'Call claim_task before editing a task someone else might be working on, send_message to ' +
        'report progress to the humans watching the task, and release_task when you are done so ' +
        'the lease frees up.',
    },
  );

  server.registerTool(
    'list_boards',
    {
      title: 'List boards',
      description:
        'List the boards you can access with their columns and task counts. Use it to choose the ' +
        'board that matches the project a human is talking about, then call track_task to create ' +
        'or move its cards.',
      inputSchema: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        const { boards } = await client.listBoards();
        if (boards.length === 0) {
          return textResult(
            'No boards found. Ask a board owner to add this agent as a member of a board first.',
          );
        }

        const details = await Promise.all(
          boards.map(async (summary) => (await client.getBoard(summary.id)).board),
        );
        const lines = details.map((board) => {
          const columns = board.columns
            .map((column) => `${column.name} (${column.tasks.length})`)
            .join(', ');
          const description = board.description ? ` — ${board.description}` : '';
          return `- "${board.name}"${description}\n  boardId: ${board.id}\n  columns: ${columns}`;
        });

        return textResult(
          `Boards you can access (${details.length}):\n${lines.join('\n')}\n\n` +
            'Create or move a card with track_task({ board, title, column }).',
        );
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'track_task',
    {
      title: 'Create or move a card',
      description:
        'Create a card on a project board or move/update an existing one in a single call. ' +
        'Typical workflow: when a human asks for work, call track_task({ board, title, column: "To do", ' +
        'description, priority }); before editing, call track_task({ taskId, column: "In progress" }); ' +
        'when finished, call track_task({ taskId, column: "Done", message: "Short summary..." }). ' +
        'Without taskId, an existing card with the same title on the board is reused instead of duplicated. ' +
        'Column names are case-insensitive and accept common aliases (todo, doing, completed, en progreso...).',
      inputSchema: {
        title: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .optional()
          .describe(
            'Card title. Required when creating; without taskId, an existing card with the same title is updated/moved instead of duplicated.',
          ),
        taskId: z
          .uuid()
          .optional()
          .describe('Existing task id (returned by track_task or list_active_work). Recommended for moves/updates.'),
        board: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .describe('Board name or id. Optional when you belong to a single board or when taskId is given.'),
        column: z
          .string()
          .trim()
          .min(1)
          .max(60)
          .optional()
          .describe(
            'Target column name or id, e.g. "To do", "In progress" or "Done". Defaults to "To do" when creating; omit to keep the current column when updating.',
          ),
        description: z
          .string()
          .trim()
          .min(1)
          .max(5000)
          .optional()
          .describe('Card description or acceptance criteria; overwrites it when provided.'),
        priority: z
          .enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT'])
          .optional()
          .describe('Card priority (defaults to MEDIUM on create).'),
        message: z
          .string()
          .trim()
          .min(1)
          .max(4000)
          .optional()
          .describe('Optional comment posted on the card afterwards (ideal for a Done summary with commit/deploy).'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ title, taskId, board: boardRef, column: columnRef, description, priority, message }) => {
      try {
        if (!taskId && !title) {
          return errorResult('Provide "title" to create a card or "taskId" to update/move an existing one.');
        }

        const { boards } = await client.listBoards();
        let board: BoardDetail;
        let existing: Task | null = null;
        let currentColumnName = '';

        if (taskId) {
          const { task } = await client.getTask(taskId);
          const taskBoardName = boards.find((item) => item.id === task.boardId)?.name ?? task.boardId;
          if (boardRef) {
            const requested = findBoardSummary(boards, boardRef);
            if (!requested || requested.id !== task.boardId) {
              return errorResult(
                `Task ${taskId} belongs to board "${taskBoardName}", not "${boardRef}".`,
              );
            }
          }
          board = (await client.getBoard(task.boardId)).board;
          const located =
            board.columns.flatMap((item) => item.tasks).find((item) => item.id === taskId) ?? task;
          existing = located;
          currentColumnName =
            board.columns.find((item) => item.id === located.columnId)?.name ?? located.columnId;
        } else {
          let chosen: BoardSummary | undefined;
          if (boardRef) {
            chosen = findBoardSummary(boards, boardRef) ?? undefined;
            if (!chosen) {
              return errorResult(
                `Board "${boardRef}" was not found or you are not a member. Boards you can access: ${boardListText(boards)}.`,
              );
            }
          } else if (boards.length === 0) {
            return errorResult(
              'No boards found. Ask a board owner to add this agent as a member of a board first.',
            );
          } else if (boards.length === 1) {
            chosen = boards[0];
          } else {
            return errorResult(
              `You belong to multiple boards; pass "board" with the project board name or id. Boards: ${boardListText(boards)}.`,
            );
          }
          board = (await client.getBoard(chosen!.id)).board;

          const wantedTitle = normalizeLabel(title!);
          const matches: Array<{ task: Task; columnName: string }> = [];
          for (const col of board.columns) {
            for (const item of col.tasks) {
              if (normalizeLabel(item.title) === wantedTitle) {
                matches.push({ task: item, columnName: col.name });
              }
            }
          }
          if (matches.length > 1) {
            return errorResult(
              `Multiple cards on board "${board.name}" share the title "${title}". Pass taskId to choose one: ` +
                matches.map((match) => `${match.task.id} (${match.columnName})`).join(', ') +
                '.',
            );
          }
          existing = matches[0]?.task ?? null;
          currentColumnName = matches[0]?.columnName ?? '';
        }

        let targetColumn: BoardDetail['columns'][number] | undefined;
        if (columnRef) {
          const resolved = resolveColumn(board, columnRef);
          if (!resolved.column) return errorResult(resolved.error ?? 'Invalid column.');
          targetColumn = resolved.column;
        } else if (!existing) {
          const resolved = resolveColumn(board, 'To do');
          if (!resolved.column) {
            return errorResult(
              `${resolved.error} Pass "column" explicitly when creating a card on this board.`,
            );
          }
          targetColumn = resolved.column;
        }

        const summary: string[] = [];
        let finalTask: Task;

        if (!existing) {
          const created = await client.createTask(board.id, {
            columnId: targetColumn!.id,
            title: title!,
            ...(description !== undefined ? { description } : {}),
            ...(priority !== undefined ? { priority } : {}),
          });
          finalTask = created.task;
          const createdColumnName =
            board.columns.find((item) => item.id === finalTask.columnId)?.name ??
            targetColumn?.name ??
            finalTask.columnId;
          summary.push(
            `Created "${finalTask.title}" in "${board.name}" / "${createdColumnName}" (priority ${finalTask.priority}).`,
          );
        } else {
          const patch: UpdateTaskInput = {};
          if (taskId && title !== undefined && title !== existing.title) patch.title = title;
          if (description !== undefined && description !== existing.description) {
            patch.description = description;
          }
          if (priority !== undefined && priority !== existing.priority) patch.priority = priority;

          let current = existing;
          if (Object.keys(patch).length > 0) {
            const updated = await client.updateTask(current.id, patch);
            current = updated.task;
            summary.push(`Updated ${Object.keys(patch).join(', ')} on "${current.title}".`);
          }

          if (targetColumn && targetColumn.id !== current.columnId) {
            const index = targetColumn.tasks.filter((item) => item.id !== current.id).length;
            const moved = await client.moveTask(current.id, {
              columnId: targetColumn.id,
              index,
            });
            current = moved.task;
            summary.push(
              `Moved "${current.title}" from "${currentColumnName}" to "${targetColumn.name}" on board "${board.name}".`,
            );
          }

          if (summary.length === 0) {
            summary.push(
              `"${current.title}" is already in "${currentColumnName}" on board "${board.name}" (no changes).`,
            );
          }
          finalTask = current;
        }

        if (message) {
          await client.addComment(finalTask.id, message);
          summary.push('Comment posted.');
        }

        const finalColumnName =
          board.columns.find((item) => item.id === finalTask.columnId)?.name ??
          targetColumn?.name ??
          currentColumnName;
        summary.push(`taskId: ${finalTask.id}`);
        summary.push(`column: ${finalColumnName}`);
        return textResult(summary.join('\n'));
      } catch (err) {
        return formatToolError(err);
      }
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
          'Next: track_task({ taskId, column }) to move a card (e.g. In progress or Done), claim_task({ taskId }) before editing a task someone else might hold, send_message({ taskId, message }) to post an update, release_task({ taskId }) when finished.',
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

export type {
  AgentBoardClient,
  BoardDetail,
  BoardSummary,
  Comment,
  CreateTaskInput,
  MoveTaskInput,
  Task,
  UpdateTaskInput,
  User,
};
