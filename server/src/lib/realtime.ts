import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';

import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';

import type { Column, Prisma } from '../generated/prisma/client.js';
import type { UserKind } from '../generated/prisma/enums.js';
import { resolveUserFromToken, SESSION_COOKIE } from './auth.js';
import { actorSelect, boardDetailInclude, taskInclude } from './includes.js';
import { prisma } from './prisma.js';

export interface Actor {
  id: string;
  name: string;
  kind: UserKind;
}

type TaskPayload = Prisma.TaskGetPayload<{ include: typeof taskInclude }>;
type CommentPayload = Prisma.CommentGetPayload<{
  include: { author: { select: typeof actorSelect } };
}>;
type BoardPayload = Prisma.BoardGetPayload<{ include: typeof boardDetailInclude }>;

/**
 * Events fanned out to everyone currently subscribed to a board. Every REST
 * mutation publishes one after its transaction commits. `task.updated` covers
 * edits, moves and lease (lock) changes because the payload is the complete
 * task row with relations.
 */
export type BoardEvent =
  | { type: 'task.created'; boardId: string; task: TaskPayload }
  | { type: 'task.updated'; boardId: string; task: TaskPayload }
  | { type: 'task.deleted'; boardId: string; taskId: string }
  | {
      type: 'comment.created';
      boardId: string;
      taskId: string;
      comment: CommentPayload;
      commentCount: number;
    }
  | { type: 'column.created'; boardId: string; column: Column }
  | { type: 'column.updated'; boardId: string; column: Column }
  | { type: 'column.deleted'; boardId: string; columnId: string }
  | { type: 'board.updated'; boardId: string; board: BoardPayload }
  | { type: 'board.deleted'; boardId: string };

export interface PresenceViewer {
  connectionId: string;
  user: Actor;
  taskId: string | null;
}

export type ServerMessage =
  | { type: 'ready'; connectionId: string; user: Actor }
  | { type: 'subscribed'; boardId: string }
  | { type: 'presence'; boardId: string; viewers: PresenceViewer[] }
  | { type: 'pong' }
  | { type: 'error'; code: string; message: string }
  | BoardEvent;

const clientMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('subscribe'), boardId: z.uuid() }),
  z.object({ type: z.literal('unsubscribe') }),
  z.object({ type: z.literal('viewing'), taskId: z.uuid().nullable() }),
  z.object({ type: z.literal('ping') }),
]);

type ClientMessage = z.infer<typeof clientMessageSchema>;

interface Connection {
  id: string;
  socket: WebSocket;
  user: Actor;
  boardId: string | null;
  viewingTaskId: string | null;
  alive: boolean;
}

const connections = new Map<string, Connection>();

const HEARTBEAT_INTERVAL_MS = 30_000;

function send(socket: WebSocket, message: ServerMessage) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

function viewersForBoard(boardId: string): PresenceViewer[] {
  const viewers: PresenceViewer[] = [];
  for (const connection of connections.values()) {
    if (connection.boardId === boardId) {
      viewers.push({
        connectionId: connection.id,
        user: connection.user,
        taskId: connection.viewingTaskId,
      });
    }
  }
  return viewers;
}

function broadcastPresence(boardId: string) {
  const payload = JSON.stringify({
    type: 'presence',
    boardId,
    viewers: viewersForBoard(boardId),
  } satisfies ServerMessage);

  for (const connection of connections.values()) {
    if (connection.boardId === boardId && connection.socket.readyState === WebSocket.OPEN) {
      connection.socket.send(payload);
    }
  }
}

/**
 * Broadcasts a board event to every subscribed connection (including the
 * actor who triggered it, so the sender also receives the authoritative row).
 * Safe to call when no realtime server is attached.
 */
export function publishToBoard(boardId: string, event: BoardEvent) {
  const payload = JSON.stringify(event);
  for (const connection of connections.values()) {
    if (connection.boardId === boardId && connection.socket.readyState === WebSocket.OPEN) {
      connection.socket.send(payload);
    }
  }
}

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    const key = part.slice(0, separator).trim();
    if (key !== name) continue;
    const value = part.slice(separator + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return null;
}

function isActor(value: { id: string; name: string; kind: UserKind } | null): value is Actor {
  return value !== null;
}

/**
 * Browsers authenticate with the httpOnly session cookie sent on the upgrade
 * request. Non-browser clients (agents) may pass an API token as
 * `Authorization: Bearer <token>` or `?token=<token>`.
 */
async function authenticateUpgrade(req: IncomingMessage): Promise<Actor | null> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const tokenParam = url.searchParams.get('token');
  const header = req.headers.authorization;
  const bearer = header?.startsWith('Bearer ') ? header.slice(7).trim() : null;
  const cookieToken = readCookie(req.headers.cookie, SESSION_COOKIE);

  let user = null;
  if (tokenParam) {
    user = await resolveUserFromToken(tokenParam, true);
  } else if (bearer) {
    user = await resolveUserFromToken(bearer, true);
  } else if (cookieToken) {
    user = await resolveUserFromToken(cookieToken, false);
  }

  if (!isActor(user)) return null;
  return { id: user.id, name: user.name, kind: user.kind };
}

async function handleMessage(connection: Connection, raw: string) {
  const { socket } = connection;

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    send(socket, { type: 'error', code: 'INVALID_JSON', message: 'Messages must be valid JSON' });
    return;
  }

  const parsed = clientMessageSchema.safeParse(json);
  if (!parsed.success) {
    send(socket, { type: 'error', code: 'INVALID_MESSAGE', message: 'Unsupported message' });
    return;
  }

  const message: ClientMessage = parsed.data;

  if (message.type === 'ping') {
    send(socket, { type: 'pong' });
    return;
  }

  if (message.type === 'unsubscribe') {
    const previousBoardId = connection.boardId;
    if (!previousBoardId) return;
    connection.boardId = null;
    connection.viewingTaskId = null;
    broadcastPresence(previousBoardId);
    return;
  }

  if (message.type === 'subscribe') {
    const membership = await prisma.boardMember.findUnique({
      where: { boardId_userId: { boardId: message.boardId, userId: connection.user.id } },
      select: { boardId: true },
    });

    if (socket.readyState !== WebSocket.OPEN) return;

    if (!membership) {
      send(socket, { type: 'error', code: 'BOARD_NOT_FOUND', message: 'Board not found' });
      return;
    }

    const previousBoardId = connection.boardId;
    if (previousBoardId && previousBoardId !== message.boardId) {
      connection.boardId = null;
      connection.viewingTaskId = null;
      broadcastPresence(previousBoardId);
    }

    connection.boardId = message.boardId;
    connection.viewingTaskId = null;
    send(socket, { type: 'subscribed', boardId: message.boardId });
    broadcastPresence(message.boardId);
    return;
  }

  // message.type === 'viewing'
  const boardId = connection.boardId;
  if (!boardId) {
    send(socket, { type: 'error', code: 'NOT_SUBSCRIBED', message: 'Subscribe to a board first' });
    return;
  }

  if (message.taskId) {
    const task = await prisma.task.findFirst({
      where: { id: message.taskId, boardId },
      select: { id: true },
    });
    if (socket.readyState !== WebSocket.OPEN) return;
    if (!task) {
      send(socket, { type: 'error', code: 'TASK_NOT_FOUND', message: 'Task not found on this board' });
      return;
    }
  }

  if (connection.viewingTaskId === message.taskId) return;
  connection.viewingTaskId = message.taskId;
  broadcastPresence(boardId);
}

function registerConnection(ws: WebSocket, user: Actor) {
  const connection: Connection = {
    id: randomUUID(),
    socket: ws,
    user,
    boardId: null,
    viewingTaskId: null,
    alive: true,
  };
  connections.set(connection.id, connection);

  send(ws, { type: 'ready', connectionId: connection.id, user: connection.user });

  ws.on('pong', () => {
    connection.alive = true;
  });

  ws.on('message', (data) => {
    const raw = typeof data === 'string' ? data : data.toString('utf8');
    void handleMessage(connection, raw).catch(() => {
      send(ws, { type: 'error', code: 'INTERNAL_ERROR', message: 'Could not process message' });
    });
  });

  ws.on('close', () => {
    const boardId = connection.boardId;
    connections.delete(connection.id);
    if (boardId) broadcastPresence(boardId);
  });

  ws.on('error', () => {
    ws.terminate();
  });
}

export interface RealtimeHandle {
  wss: WebSocketServer;
  close: () => void;
}

/**
 * Attaches the `/ws` WebSocket endpoint to an HTTP server. Runs in the same
 * process as the REST API and keeps presence state in memory.
 */
export function attachRealtime(server: HttpServer): RealtimeHandle {
  const wss = new WebSocketServer({ noServer: true });

  const heartbeat = setInterval(() => {
    for (const connection of connections.values()) {
      if (!connection.alive) {
        connection.socket.terminate();
        continue;
      }
      connection.alive = false;
      try {
        connection.socket.ping();
      } catch {
        connection.socket.terminate();
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref();

  const rejectUpgrade = (socket: Duplex, status: number, statusText: string, body = '') => {
    socket.on('error', () => {});
    socket.write(
      `HTTP/1.1 ${status} ${statusText}\r\n` +
        'Content-Type: application/json\r\n' +
        'Connection: close\r\n' +
        `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n` +
        body,
    );
    socket.destroy();
  };

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }

    void (async () => {
      try {
        const user = await authenticateUpgrade(req);
        if (!user) {
          rejectUpgrade(
            socket,
            401,
            'Unauthorized',
            JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Sign in first' } }),
          );
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          registerConnection(ws, user);
        });
      } catch {
        socket.destroy();
      }
    })();
  };

  server.on('upgrade', onUpgrade);

  const close = () => {
    clearInterval(heartbeat);
    server.off('upgrade', onUpgrade);
    for (const connection of connections.values()) {
      connection.socket.terminate();
    }
    connections.clear();
    wss.close();
  };

  return { wss, close };
}
