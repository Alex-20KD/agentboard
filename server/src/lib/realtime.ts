import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';

import { Client as PgClient, type Notification } from 'pg';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';

import type { Column, Prisma } from '../generated/prisma/client.js';
import type { UserKind } from '../generated/prisma/enums.js';
import { resolveUserFromToken, SESSION_COOKIE } from './auth.js';
import { env } from './env.js';
import { actorSelect, taskInclude } from './includes.js';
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
type MemberPayload = Prisma.BoardMemberGetPayload<{
  include: { user: { select: typeof actorSelect } };
}>;

export interface BoardSummaryPayload {
  id: string;
  name: string;
  description: string | null;
}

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
  | { type: 'board.updated'; boardId: string; board: BoardSummaryPayload }
  | { type: 'board.member_added'; boardId: string; member: MemberPayload }
  | { type: 'board.member_removed'; boardId: string; userId: string }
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

/**
 * Instance identity: local sockets get events immediately, while other API
 * instances receive them through Postgres NOTIFY and skip their own origin.
 */
const INSTANCE_ID = randomUUID();

const EVENT_CHANNEL = 'agentboard_events';
const PRESENCE_CHANNEL = 'agentboard_presence';
const HEARTBEAT_INTERVAL_MS = 15_000;
const PRESENCE_STALE_MS = 45_000;
const MAX_NOTIFY_BYTES = 7900;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function send(socket: WebSocket, message: ServerMessage) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

function broadcastLocal(boardId: string, event: BoardEvent) {
  const payload = JSON.stringify(event);
  for (const connection of connections.values()) {
    if (connection.boardId === boardId && connection.socket.readyState === WebSocket.OPEN) {
      connection.socket.send(payload);
    }
  }
}

function hasLocalConnections(boardId: string): boolean {
  for (const connection of connections.values()) {
    if (connection.boardId === boardId && connection.socket.readyState === WebSocket.OPEN) return true;
  }
  return false;
}

async function notify(channel: string, payload: string) {
  await prisma.$executeRaw`SELECT pg_notify(${channel}, ${payload})`;
}

/**
 * Broadcasts a board event to every subscribed connection (including the
 * actor who triggered it, so the sender also receives the authoritative row).
 * Local sockets receive it synchronously; other API instances are reached via
 * Postgres NOTIFY/NOTIFY so the hub also works when the API is scaled out (for
 * example several serverless instances).
 */
export function publishToBoard(boardId: string, event: BoardEvent) {
  broadcastLocal(boardId, event);

  const forwarded = JSON.stringify({ ...event, __origin: INSTANCE_ID });
  if (Buffer.byteLength(forwarded) > MAX_NOTIFY_BYTES) {
    console.warn(
      `[realtime] skipping cross-instance fan-out for ${event.type} on board ${boardId}: payload too large`,
    );
    return;
  }
  void notify(EVENT_CHANNEL, forwarded).catch((err) => {
    console.warn(`[realtime] could not publish ${event.type}: ${errorMessage(err)}`);
  });
}

async function broadcastPresence(boardId: string) {
  if (!hasLocalConnections(boardId)) return;

  const cutoff = new Date(Date.now() - PRESENCE_STALE_MS);
  const rows = await prisma.realtimePresence.findMany({
    where: { boardId, updatedAt: { gte: cutoff } },
    orderBy: { updatedAt: 'asc' },
    include: { user: { select: actorSelect } },
  });
  const viewers: PresenceViewer[] = rows.map((row) => ({
    connectionId: row.connectionId,
    user: row.user,
    taskId: row.taskId,
  }));
  const payload = JSON.stringify({
    type: 'presence',
    boardId,
    viewers,
  } satisfies ServerMessage);

  for (const connection of connections.values()) {
    if (connection.boardId === boardId && connection.socket.readyState === WebSocket.OPEN) {
      connection.socket.send(payload);
    }
  }
}

/** Recomputes presence for a board on this instance and asks others to do the same. */
async function refreshPresence(boardId: string) {
  try {
    await broadcastPresence(boardId);
  } catch (err) {
    console.warn(`[realtime] could not broadcast presence for board ${boardId}: ${errorMessage(err)}`);
  }
  try {
    await notify(PRESENCE_CHANNEL, JSON.stringify({ boardId, origin: INSTANCE_ID }));
  } catch (err) {
    console.warn(`[realtime] could not publish presence change: ${errorMessage(err)}`);
  }
}

/* ---------- Postgres LISTEN bridge (cross-instance fan-out) ---------- */

let listenerClient: PgClient | null = null;
let listenerConnecting: Promise<void> | null = null;
let listenerDisposed = false;
let listenerRetryTimer: ReturnType<typeof setTimeout> | undefined;
let listenerAttempt = 0;

function realtimeDatabaseUrl(): string {
  return (
    process.env.REALTIME_DATABASE_URL ||
    process.env.DATABASE_URL_UNPOOLED ||
    env.REALTIME_DATABASE_URL ||
    env.DATABASE_URL
  );
}

function scheduleListenerReconnect() {
  if (listenerDisposed || listenerRetryTimer) return;
  const delay = Math.min(1000 * 2 ** listenerAttempt, 30_000);
  listenerAttempt += 1;
  listenerRetryTimer = setTimeout(() => {
    listenerRetryTimer = undefined;
    ensureListener();
  }, delay);
  listenerRetryTimer.unref?.();
}

function handleNotification(message: Notification) {
  const payload = message.payload ?? '';
  if (message.channel === EVENT_CHANNEL) {
    try {
      const parsed = JSON.parse(payload) as BoardEvent & { __origin?: string };
      if (parsed.__origin === INSTANCE_ID) return;
      const { __origin: _origin, ...event } = parsed;
      const boardId = (event as BoardEvent).boardId;
      if (typeof boardId === 'string') {
        broadcastLocal(boardId, event as BoardEvent);
      }
    } catch {
      console.warn('[realtime] ignored malformed board event from Postgres');
    }
    return;
  }

  if (message.channel === PRESENCE_CHANNEL) {
    try {
      const parsed = JSON.parse(payload) as { boardId?: string; origin?: string };
      if (!parsed.boardId || parsed.origin === INSTANCE_ID) return;
      void broadcastPresence(parsed.boardId).catch((err) => {
        console.warn(`[realtime] could not refresh presence: ${errorMessage(err)}`);
      });
    } catch {
      console.warn('[realtime] ignored malformed presence change from Postgres');
    }
  }
}

async function openListener() {
  const client = new PgClient({
    connectionString: realtimeDatabaseUrl(),
    connectionTimeoutMillis: 5000,
    application_name: 'agentboard-realtime',
  });

  client.on('notification', handleNotification);
  client.on('error', (err) => {
    console.warn(`[realtime] Postgres listener error: ${err.message}`);
    if (listenerClient === client) listenerClient = null;
    void client.end().catch(() => {});
    scheduleListenerReconnect();
  });
  client.on('end', () => {
    if (listenerClient === client) listenerClient = null;
    if (!listenerDisposed) scheduleListenerReconnect();
  });

  try {
    await client.connect();
    await client.query(`LISTEN ${EVENT_CHANNEL}`);
    await client.query(`LISTEN ${PRESENCE_CHANNEL}`);
    if (listenerDisposed) {
      await client.end().catch(() => {});
      return;
    }
    listenerClient = client;
    listenerAttempt = 0;
  } catch (err) {
    console.warn(`[realtime] could not start Postgres listener: ${errorMessage(err)}`);
    await client.end().catch(() => {});
    scheduleListenerReconnect();
  }
}

function ensureListener() {
  if (listenerDisposed || listenerClient || listenerConnecting) return;
  listenerConnecting = openListener().finally(() => {
    listenerConnecting = null;
  });
}

function startListener() {
  listenerDisposed = false;
  listenerAttempt = 0;
  // Serverless platforms (Vercel) should only hold a listener connection while
  // a WebSocket is actually open; every long-running host can start eagerly.
  if (process.env.VERCEL !== '1') {
    ensureListener();
  }
}

function stopListener() {
  listenerDisposed = true;
  if (listenerRetryTimer) {
    clearTimeout(listenerRetryTimer);
    listenerRetryTimer = undefined;
  }
  const client = listenerClient;
  listenerClient = null;
  if (client) void client.end().catch(() => {});
}

/* ---------- Upgrade authentication ---------- */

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

/* ---------- Socket protocol ---------- */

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
    await prisma.realtimePresence.deleteMany({ where: { connectionId: connection.id } });
    await refreshPresence(previousBoardId);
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
      await prisma.realtimePresence.deleteMany({ where: { connectionId: connection.id } });
      await refreshPresence(previousBoardId);
      if (socket.readyState !== WebSocket.OPEN) return;
    }

    connection.boardId = message.boardId;
    connection.viewingTaskId = null;
    await prisma.realtimePresence.upsert({
      where: { connectionId: connection.id },
      create: {
        connectionId: connection.id,
        boardId: message.boardId,
        userId: connection.user.id,
        taskId: null,
      },
      update: { boardId: message.boardId, userId: connection.user.id, taskId: null },
    });
    if (socket.readyState !== WebSocket.OPEN) {
      await prisma.realtimePresence.deleteMany({ where: { connectionId: connection.id } });
      return;
    }

    send(socket, { type: 'subscribed', boardId: message.boardId });
    await refreshPresence(message.boardId);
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
  await prisma.realtimePresence.updateMany({
    where: { connectionId: connection.id },
    data: { taskId: message.taskId },
  });
  await refreshPresence(boardId);
}

function registerConnection(ws: WebSocket, user: Actor) {
  ensureListener();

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

  // Messages for one connection are processed in order so rapid subscribe /
  // viewing / unsubscribe sequences cannot race on the presence row.
  let queue = Promise.resolve();
  ws.on('message', (data) => {
    const raw = typeof data === 'string' ? data : data.toString('utf8');
    queue = queue
      .then(() => handleMessage(connection, raw))
      .catch(() => {
        send(ws, { type: 'error', code: 'INTERNAL_ERROR', message: 'Could not process message' });
      });
  });

  ws.on('close', () => {
    const boardId = connection.boardId;
    connection.boardId = null;
    connection.viewingTaskId = null;
    connections.delete(connection.id);
    if (!boardId) return;
    void (async () => {
      try {
        await prisma.realtimePresence.deleteMany({ where: { connectionId: connection.id } });
      } catch (err) {
        console.warn(`[realtime] could not remove presence row: ${errorMessage(err)}`);
      }
      await refreshPresence(boardId);
    })();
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
 * process as the REST API. Board events fan out across instances through
 * Postgres NOTIFY and presence lives in the `RealtimePresence` table, so
 * several API processes (including serverless functions) share one board.
 */
export function attachRealtime(server: HttpServer): RealtimeHandle {
  const wss = new WebSocketServer({ noServer: true });
  startListener();

  const heartbeat = setInterval(() => {
    const active: Connection[] = [];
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
      active.push(connection);
    }
    if (active.length === 0) return;

    const connectionIds = active.map((connection) => connection.id);
    void (async () => {
      try {
        await prisma.realtimePresence.updateMany({
          where: { connectionId: { in: connectionIds } },
          data: { updatedAt: new Date() },
        });
        const cutoff = new Date(Date.now() - PRESENCE_STALE_MS);
        const stale = await prisma.realtimePresence.findMany({
          where: { updatedAt: { lt: cutoff } },
          select: { boardId: true },
          distinct: ['boardId'],
        });
        if (stale.length === 0) return;
        await prisma.realtimePresence.deleteMany({ where: { updatedAt: { lt: cutoff } } });
        for (const { boardId } of stale) {
          await refreshPresence(boardId);
        }
      } catch (err) {
        console.warn(`[realtime] heartbeat failed: ${errorMessage(err)}`);
      }
    })();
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
    stopListener();
    wss.close();
  };

  return { wss, close };
}
