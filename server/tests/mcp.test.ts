import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { hashApiToken } from '../src/lib/auth.js';
import { prisma } from '../src/lib/prisma.js';
import { app, createBoard, newAgent, registerUser, resetDatabase } from './helpers.js';

let httpServer: Server | null = null;

async function startServer(): Promise<number> {
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  httpServer = server;
  return (server.address() as AddressInfo).port;
}

function textOf(result: Awaited<ReturnType<Client['callTool']>>): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  return content
    .filter((item) => item.type === 'text')
    .map((item) => item.text ?? '')
    .join('\n');
}

describe('hosted MCP endpoint', () => {
  beforeEach(resetDatabase);
  afterEach(async () => {
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
      httpServer = null;
    }
  });

  it('rejects unauthenticated and non-agent requests', async () => {
    const port = await startServer();
    const endpoint = `http://127.0.0.1:${port}/mcp`;

    const anonymous = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get('www-authenticate')).toContain('Bearer');

    // A human session cookie is not accepted on the agent MCP endpoint.
    const human = newAgent();
    await registerUser(human);
    const res = await human.post('/mcp').send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(res.status).toBe(401);

    const agentToken = 'agent-token-for-get-test-123456';
    await prisma.user.create({
      data: {
        email: 'agent@example.com',
        name: 'Agent',
        kind: 'AGENT',
        apiTokenHash: hashApiToken(agentToken),
      },
    });
    const getRes = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${agentToken}` },
    });
    expect(getRes.status).toBe(405);
  });

  it('lets an AI client list work, claim, message and release a task over HTTP', async () => {
    const port = await startServer();
    const ownerAgent = newAgent();
    await registerUser(ownerAgent, { name: 'Owner' });
    const board = await createBoard(ownerAgent, 'MCP Board');

    const taskRes = await ownerAgent
      .post(`/api/boards/${board.id}/tasks`)
      .send({ columnId: board.columns[0]!.id, title: 'Wire up the hosted MCP server' })
      .expect(201);
    const taskId = taskRes.body.task.id as string;

    const created = await ownerAgent
      .post(`/api/boards/${board.id}/agents`)
      .send({ name: 'Hosted Agent' })
      .expect(201);
    const token = created.body.token as string;
    const agentId = created.body.agent.id as string;

    // A second task leased by a human verifies conflict errors travel through MCP.
    const lockedRes = await ownerAgent
      .post(`/api/boards/${board.id}/tasks`)
      .send({ columnId: board.columns[0]!.id, title: 'Human-owned task' })
      .expect(201);
    const lockedTaskId = lockedRes.body.task.id as string;
    await ownerAgent.post(`/api/tasks/${lockedTaskId}/claim`).expect(200);

    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${port}/mcp`),
      { requestInit: { headers: { Authorization: `Bearer ${token}` } } },
    );
    const client = new Client({ name: 'agentboard-test', version: '0.0.1' });
    await client.connect(transport);

    try {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(
        expect.arrayContaining(['list_active_work', 'claim_task', 'release_task', 'send_message']),
      );

      const listed = textOf(await client.callTool({ name: 'list_active_work', arguments: {} }));
      expect(listed).toContain('Wire up the hosted MCP server');
      expect(listed).toContain(taskId);
      expect(listed).toContain('claimed by Owner');

      const claimed = await client.callTool({
        name: 'claim_task',
        arguments: { taskId },
      });
      expect(claimed.isError).not.toBe(true);
      expect(textOf(claimed)).toContain('Claimed "Wire up the hosted MCP server"');

      const stored = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
      expect(stored.lockedById).toBe(agentId);

      const conflict = await client.callTool({
        name: 'claim_task',
        arguments: { taskId: lockedTaskId },
      });
      expect(conflict.isError).toBe(true);
      expect(textOf(conflict)).toContain('TASK_LOCKED');
      expect(textOf(conflict)).toContain('Owner');

      const message = await client.callTool({
        name: 'send_message',
        arguments: { taskId, message: 'Working on the hosted endpoint now.' },
      });
      expect(message.isError).not.toBe(true);
      expect(textOf(message)).toContain('Hosted Agent');

      const comments = await prisma.comment.findMany({ where: { taskId } });
      expect(comments).toHaveLength(1);
      expect(comments[0]!.body).toBe('Working on the hosted endpoint now.');

      const released = await client.callTool({
        name: 'release_task',
        arguments: { taskId },
      });
      expect(released.isError).not.toBe(true);
      const afterRelease = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
      expect(afterRelease.lockedById).toBeNull();

      const activity = await prisma.activityLog.findMany({
        where: { boardId: board.id, taskId },
        orderBy: { createdAt: 'asc' },
      });
      expect(activity.map((entry) => entry.action)).toEqual(
        expect.arrayContaining(['task.claimed', 'comment.created', 'task.released']),
      );
    } finally {
      await client.close();
    }
  });
});
