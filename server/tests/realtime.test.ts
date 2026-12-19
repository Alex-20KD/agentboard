import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Client as PgClient } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import { hashApiToken } from '../src/lib/auth.js';
import { prisma } from '../src/lib/prisma.js';
import {
  attachRealtime,
  type RealtimeHandle,
  type ServerMessage,
} from '../src/lib/realtime.js';
import { app, resetDatabase } from './helpers.js';

type MessageOf<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;

interface TestClient {
  ws: WebSocket;
  waitFor<T extends ServerMessage['type']>(
    type: T,
    predicate?: (message: MessageOf<T>) => boolean,
    timeoutMs?: number,
  ): Promise<MessageOf<T>>;
  send(message: unknown): void;
  close(): Promise<void>;
}

function connectWs(url: string, options: { cookie?: string; token?: string } = {}): Promise<TestClient> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (options.cookie) headers.Cookie = options.cookie;
    const wsUrl = options.token ? `${url}?token=${encodeURIComponent(options.token)}` : url;
    const ws = new WebSocket(wsUrl, { headers });
    const pending: ServerMessage[] = [];
    const listeners = new Set<() => void>();
    let opened = false;

    const client: TestClient = {
      ws,
      waitFor(type, predicate = () => true, timeoutMs = 3000) {
        return new Promise((resolve, reject) => {
          const tryResolve = () => {
            const found = pending.find((message) => message.type === type && predicate(message as never));
            if (!found) return;
            pending.splice(pending.indexOf(found), 1);
            cleanup();
            resolve(found as never);
          };
          const onChange = () => tryResolve();
          const timer = setTimeout(() => {
            cleanup();
            reject(
              new Error(
                `Timed out waiting for "${String(type)}". Pending: [${pending.map((m) => m.type).join(', ')}]`,
              ),
            );
          }, timeoutMs);
          const cleanup = () => {
            clearTimeout(timer);
            listeners.delete(onChange);
          };
          listeners.add(onChange);
          tryResolve();
        });
      },
      send(message) {
        ws.send(JSON.stringify(message));
      },
      close() {
        if (ws.readyState === WebSocket.CLOSED) return Promise.resolve();
        return new Promise((done) => {
          ws.once('close', () => done());
          ws.close();
        });
      },
    };

    ws.on('message', (data) => {
      pending.push(JSON.parse(data.toString()) as ServerMessage);
      for (const listener of [...listeners]) listener();
    });
    ws.on('open', () => {
      opened = true;
      resolve(client);
    });
    ws.on('unexpected-response', (_req, res) => {
      reject(new Error(`Unexpected response ${res.statusCode}`));
    });
    ws.on('error', (err) => {
      if (!opened) reject(err);
    });
  });
}

let server: Server;
let realtime: RealtimeHandle;
let wsUrl: string;

beforeAll(async () => {
  server = createServer(app);
  realtime = attachRealtime(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  wsUrl = `ws://127.0.0.1:${port}/ws`;
});

afterAll(async () => {
  realtime.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(resetDatabase);

interface TestUser {
  id: string;
  name: string;
  cookie: string;
}

async function register(name: string, email: string): Promise<TestUser> {
  const res = await request(app)
    .post('/api/auth/register')
    .send({ email, name, password: 'password123' })
    .expect(201);
  const setCookie = res.headers['set-cookie'];
  const cookies = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const cookie = cookies.map((value) => value.split(';')[0]).join('; ');
  return { id: res.body.user.id as string, name, cookie };
}

async function createBoardAs(user: TestUser, name = 'Realtime board') {
  const res = await request(app)
    .post('/api/boards')
    .set('Cookie', user.cookie)
    .send({ name })
    .expect(201);
  return res.body.board as {
    id: string;
    name: string;
    columns: Array<{ id: string; name: string }>;
  };
}

async function addMember(boardId: string, userId: string) {
  await prisma.boardMember.create({ data: { boardId, userId, role: 'MEMBER' } });
}

async function createTaskAs(user: TestUser, boardId: string, columnId: string, title: string) {
  const res = await request(app)
    .post(`/api/boards/${boardId}/tasks`)
    .set('Cookie', user.cookie)
    .send({ title, columnId })
    .expect(201);
  return res.body.task as { id: string; title: string; columnId: string };
}

describe('realtime WebSocket hub', () => {
  it('rejects unauthenticated and invalid-token upgrades with 401', async () => {
    await expect(connectWs(wsUrl)).rejects.toThrow('401');
    await expect(connectWs(wsUrl, { token: 'not-a-valid-token' })).rejects.toThrow('401');
  });

  it('tracks presence per board: subscribe, viewing, disconnect and membership checks', async () => {
    const owner = await register('Owner', 'owner@rt.test');
    const member = await register('Member', 'member@rt.test');
    const outsider = await register('Outsider', 'outsider@rt.test');
    const board = await createBoardAs(owner);
    await addMember(board.id, member.id);
    const task = await createTaskAs(owner, board.id, board.columns[0]!.id, 'Watched task');

    const ownerWs = await connectWs(wsUrl, { cookie: owner.cookie });
    const memberWs = await connectWs(wsUrl, { cookie: member.cookie });
    const outsiderWs = await connectWs(wsUrl, { cookie: outsider.cookie });

    try {
      const ready = await ownerWs.waitFor('ready');
      expect(ready.user).toMatchObject({ id: owner.id, name: 'Owner', kind: 'HUMAN' });

      ownerWs.send({ type: 'subscribe', boardId: board.id });
      await ownerWs.waitFor('subscribed', (message) => message.boardId === board.id);
      const solo = await ownerWs.waitFor('presence');
      expect(solo.viewers).toHaveLength(1);
      expect(solo.viewers[0]).toMatchObject({ user: { id: owner.id }, taskId: null });

      // Non-members are rejected and cannot observe the board.
      outsiderWs.send({ type: 'subscribe', boardId: board.id });
      const denied = await outsiderWs.waitFor('error');
      expect(denied.code).toBe('BOARD_NOT_FOUND');

      // A second member joins: both see two viewers.
      memberWs.send({ type: 'subscribe', boardId: board.id });
      await memberWs.waitFor('subscribed');
      const bothOnMember = await memberWs.waitFor('presence', (message) => message.viewers.length === 2);
      expect(bothOnMember.viewers.map((viewer) => viewer.user.id).sort()).toEqual(
        [owner.id, member.id].sort(),
      );
      const bothOnOwner = await ownerWs.waitFor('presence', (message) => message.viewers.length === 2);
      expect(bothOnOwner.viewers.every((viewer) => viewer.taskId === null)).toBe(true);

      // The member opens the task: presence carries the task id.
      memberWs.send({ type: 'viewing', taskId: task.id });
      const viewingOwner = await ownerWs.waitFor('presence', (message) =>
        message.viewers.some((viewer) => viewer.user.id === member.id && viewer.taskId === task.id),
      );
      expect(viewingOwner.viewers).toHaveLength(2);
      const viewingMember = await memberWs.waitFor('presence', (message) =>
        message.viewers.some((viewer) => viewer.taskId === task.id),
      );
      expect(viewingMember.viewers.find((viewer) => viewer.user.id === member.id)?.taskId).toBe(
        task.id,
      );

      // Unknown task ids are rejected without changing presence.
      memberWs.send({ type: 'viewing', taskId: crypto.randomUUID() });
      const invalidTask = await memberWs.waitFor('error');
      expect(invalidTask.code).toBe('TASK_NOT_FOUND');

      // Ping/pong keeps the socket verifiable.
      ownerWs.send({ type: 'ping' });
      await ownerWs.waitFor('pong');

      // Leaving clears the viewer from everyone else's presence.
      await memberWs.close();
      const afterLeave = await ownerWs.waitFor('presence', (message) => message.viewers.length === 1);
      expect(afterLeave.viewers[0]?.user.id).toBe(owner.id);
    } finally {
      await Promise.all([ownerWs.close(), memberWs.close(), outsiderWs.close()]);
    }
  });

  it('broadcasts REST mutations, leases and task messages to subscribed members', async () => {
    const owner = await register('Owner', 'owner@rt-events.test');
    const member = await register('Member', 'member@rt-events.test');
    const board = await createBoardAs(owner);
    await addMember(board.id, member.id);

    const ownerWs = await connectWs(wsUrl, { cookie: owner.cookie });
    const memberWs = await connectWs(wsUrl, { cookie: member.cookie });

    try {
      ownerWs.send({ type: 'subscribe', boardId: board.id });
      await ownerWs.waitFor('subscribed');
      memberWs.send({ type: 'subscribe', boardId: board.id });
      await memberWs.waitFor('subscribed');
      await memberWs.waitFor('presence', (message) => message.viewers.length === 2);
      await ownerWs.waitFor('presence', (message) => message.viewers.length === 2);

      const columnId = board.columns[0]!.id;
      const doneColumnId = board.columns[2]!.id;

      // task.created
      const task = await createTaskAs(owner, board.id, columnId, 'Realtime task');
      const created = await memberWs.waitFor('task.created');
      expect(created.boardId).toBe(board.id);
      expect(created.task).toMatchObject({
        id: task.id,
        title: 'Realtime task',
        columnId,
        lockedById: null,
        _count: { comments: 0 },
      });
      // The actor who triggered the mutation also receives the event.
      await ownerWs.waitFor('task.created', (message) => message.task.id === task.id);

      // task.updated from an edit
      await request(app)
        .patch(`/api/tasks/${task.id}`)
        .set('Cookie', owner.cookie)
        .send({ title: 'Realtime task (edited)' })
        .expect(200);
      const edited = await memberWs.waitFor(
        'task.updated',
        (message) => message.task.title === 'Realtime task (edited)',
      );
      expect(edited.task.id).toBe(task.id);

      // Claiming and releasing a lease both fan out as task.updated
      await request(app).post(`/api/tasks/${task.id}/claim`).set('Cookie', member.cookie).expect(200);
      const claimed = await ownerWs.waitFor(
        'task.updated',
        (message) => message.task.lockedById === member.id,
      );
      expect(claimed.task.lockedBy).toMatchObject({ id: member.id, name: 'Member', kind: 'HUMAN' });

      await request(app).post(`/api/tasks/${task.id}/release`).set('Cookie', member.cookie).expect(200);
      const released = await ownerWs.waitFor(
        'task.updated',
        (message) => message.task.id === task.id && message.task.lockedById === null && message.task.lockedAt === null,
      );
      expect(released.task.lockExpiresAt).toBeNull();

      // Moving a task carries the new column
      await request(app)
        .post(`/api/tasks/${task.id}/move`)
        .set('Cookie', owner.cookie)
        .send({ columnId: doneColumnId, index: 0 })
        .expect(200);
      const moved = await memberWs.waitFor(
        'task.updated',
        (message) => message.task.columnId === doneColumnId,
      );
      expect(moved.task.id).toBe(task.id);

      // Task messages (comments) are delivered with the new count
      const commentRes = await request(app)
        .post(`/api/tasks/${task.id}/comments`)
        .set('Cookie', member.cookie)
        .send({ body: 'Agent here, picking this up.' })
        .expect(201);
      const commentEvent = await ownerWs.waitFor(
        'comment.created',
        (message) => message.taskId === task.id,
      );
      expect(commentEvent.comment.body).toBe('Agent here, picking this up.');
      expect(commentEvent.comment.author).toMatchObject({ id: member.id, name: 'Member' });
      expect(commentEvent.commentCount).toBe(1);

      // Columns: create, rename, delete
      const colRes = await request(app)
        .post(`/api/boards/${board.id}/columns`)
        .set('Cookie', owner.cookie)
        .send({ name: 'Later' })
        .expect(201);
      const newColumnId = colRes.body.column.id as string;
      const columnCreated = await memberWs.waitFor(
        'column.created',
        (message) => message.column.id === newColumnId,
      );
      expect(columnCreated.column.name).toBe('Later');

      await request(app)
        .patch(`/api/boards/${board.id}/columns/${newColumnId}`)
        .set('Cookie', owner.cookie)
        .send({ name: 'Someday' })
        .expect(200);
      const columnUpdated = await memberWs.waitFor(
        'column.updated',
        (message) => message.column.id === newColumnId,
      );
      expect(columnUpdated.column.name).toBe('Someday');

      await request(app)
        .delete(`/api/boards/${board.id}/columns/${newColumnId}`)
        .set('Cookie', owner.cookie)
        .expect(204);
      const columnDeleted = await memberWs.waitFor(
        'column.deleted',
        (message) => message.columnId === newColumnId,
      );
      expect(columnDeleted.boardId).toBe(board.id);

      // Board rename
      await request(app)
        .patch(`/api/boards/${board.id}`)
        .set('Cookie', owner.cookie)
        .send({ name: 'Renamed board' })
        .expect(200);
      const boardUpdated = await memberWs.waitFor('board.updated');
      expect(boardUpdated.board.name).toBe('Renamed board');

      // Task and board deletion
      await request(app).delete(`/api/tasks/${task.id}`).set('Cookie', owner.cookie).expect(204);
      const deleted = await memberWs.waitFor('task.deleted');
      expect(deleted.taskId).toBe(task.id);

      await request(app).delete(`/api/boards/${board.id}`).set('Cookie', owner.cookie).expect(204);
      const boardDeleted = await memberWs.waitFor('board.deleted');
      expect(boardDeleted.boardId).toBe(board.id);
    } finally {
      await Promise.all([ownerWs.close(), memberWs.close()]);
    }
  });

  it('lets an agent authenticate and subscribe with its API token', async () => {
    const owner = await register('Owner', 'owner@rt-agent.test');
    const board = await createBoardAs(owner);
    const token = 'agent-realtime-token';
    const agent = await prisma.user.create({
      data: {
        email: 'agent@rt.test',
        name: 'Realtime Agent',
        kind: 'AGENT',
        apiTokenHash: hashApiToken(token),
      },
    });
    await addMember(board.id, agent.id);
    const task = await createTaskAs(owner, board.id, board.columns[0]!.id, 'Agent task');

    const ownerWs = await connectWs(wsUrl, { cookie: owner.cookie });
    const agentWs = await connectWs(wsUrl, { token });
    try {
      const ready = await agentWs.waitFor('ready');
      expect(ready.user).toMatchObject({ id: agent.id, name: 'Realtime Agent', kind: 'AGENT' });

      ownerWs.send({ type: 'subscribe', boardId: board.id });
      await ownerWs.waitFor('subscribed');
      agentWs.send({ type: 'subscribe', boardId: board.id });
      await agentWs.waitFor('subscribed', (message) => message.boardId === board.id);
      await ownerWs.waitFor('presence', (message) =>
        message.viewers.some(
          (viewer) => viewer.user.id === agent.id && viewer.user.kind === 'AGENT',
        ),
      );

      agentWs.send({ type: 'viewing', taskId: task.id });
      const presence = await ownerWs.waitFor('presence', (message) =>
        message.viewers.some((viewer) => viewer.user.id === agent.id && viewer.taskId === task.id),
      );
      expect(presence.viewers).toHaveLength(2);
    } finally {
      await Promise.all([ownerWs.close(), agentWs.close()]);
    }
  });

  it('fans out events and presence across instances through Postgres NOTIFY', async () => {
    const owner = await register('Owner', 'owner@rt-bus.test');
    const member = await register('Member', 'member@rt-bus.test');
    const board = await createBoardAs(owner);
    await addMember(board.id, member.id);
    const task = await createTaskAs(owner, board.id, board.columns[0]!.id, 'Bus task');

    const ownerWs = await connectWs(wsUrl, { cookie: owner.cookie });
    const memberWs = await connectWs(wsUrl, { cookie: member.cookie });
    const bus = new PgClient({ connectionString: process.env.DATABASE_URL });
    await bus.connect();

    try {
      ownerWs.send({ type: 'subscribe', boardId: board.id });
      await ownerWs.waitFor('subscribed');
      memberWs.send({ type: 'subscribe', boardId: board.id });
      await memberWs.waitFor('subscribed');
      await ownerWs.waitFor('presence', (message) => message.viewers.length === 2);
      await memberWs.waitFor('presence', (message) => message.viewers.length === 2);

      // Simulate a mutation handled by another API instance: it publishes a
      // board event with a different origin through Postgres NOTIFY.
      const remoteEvent = {
        type: 'task.updated',
        boardId: board.id,
        task: { id: task.id, boardId: board.id, columnId: task.columnId, title: 'Updated elsewhere' },
        __origin: 'another-instance',
      };
      const received = await waitForRemoteEvent(() =>
        bus.query('SELECT pg_notify($1, $2)', ['agentboard_events', JSON.stringify(remoteEvent)]),
      );
      async function waitForRemoteEvent(notifyFn: () => Promise<unknown>) {
        for (let attempt = 0; attempt < 25; attempt += 1) {
          await notifyFn();
          try {
            return await memberWs.waitFor(
              'task.updated',
              (message) => message.task.title === 'Updated elsewhere',
              200,
            );
          } catch {
            // The listener connects asynchronously on first WebSocket.
          }
        }
        throw new Error('Remote event was never delivered');
      }
      expect(received.boardId).toBe(board.id);
      expect(received.task.id).toBe(task.id);

      // Presence from another instance: a remote connection is visible after
      // its NOTIFY arrives, while rows older than the stale cutoff are hidden.
      await prisma.realtimePresence.create({
        data: {
          connectionId: 'remote-connection',
          boardId: board.id,
          userId: member.id,
          taskId: task.id,
        },
      });
      await bus.query(
        'INSERT INTO "RealtimePresence" ("connectionId", "boardId", "userId", "taskId", "updatedAt") ' +
          "VALUES ('stale-connection', $1, $2, NULL, NOW() - INTERVAL '2 minutes')",
        [board.id, member.id],
      );

      let remotePresence:
        | { viewers: Array<{ connectionId: string; user: { id: string }; taskId: string | null }> }
        | null = null;
      for (let attempt = 0; attempt < 25 && !remotePresence; attempt += 1) {
        await bus.query('SELECT pg_notify($1, $2)', [
          'agentboard_presence',
          JSON.stringify({ boardId: board.id, origin: 'another-instance' }),
        ]);
        try {
          remotePresence = await ownerWs.waitFor(
            'presence',
            (message) =>
              message.viewers.some((viewer) => viewer.connectionId === 'remote-connection'),
            200,
          );
        } catch {
          // Retry until the listener is connected.
        }
      }
      expect(remotePresence).not.toBeNull();
      const connectionIds = remotePresence!.viewers.map((viewer) => viewer.connectionId);
      expect(connectionIds).toContain('remote-connection');
      expect(connectionIds).not.toContain('stale-connection');
      const remoteViewer = remotePresence!.viewers.find(
        (viewer) => viewer.connectionId === 'remote-connection',
      );
      expect(remoteViewer).toMatchObject({ user: { id: member.id }, taskId: task.id });
    } finally {
      await bus.end();
      await prisma.realtimePresence.deleteMany({
        where: { connectionId: { in: ['remote-connection', 'stale-connection'] } },
      });
      await Promise.all([ownerWs.close(), memberWs.close()]);
    }
  });
});
