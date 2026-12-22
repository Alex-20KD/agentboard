import { createAgentBoardMcpServer } from '@agentboard/mcp/server';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Router, type Response } from 'express';

import { createAgentBoardToolClient } from '../lib/agent-tools-client.js';
import { env } from '../lib/env.js';
import { clientIp, rateLimit } from '../lib/rate-limit.js';

export const mcpRouter = Router();

const mcpRateLimiter = rateLimit({
  scope: 'mcp',
  windowMs: 60_000,
  max: () => env.RATE_LIMIT_MCP_MAX,
  identifier: (req) =>
    req.user?.kind === 'AGENT' ? `agent:${req.user.id}` : `ip:${clientIp(req)}`,
  message: 'MCP rate limit exceeded. Please retry shortly.',
});

function unauthorized(res: Response) {
  res
    .status(401)
    .set('WWW-Authenticate', 'Bearer realm="agentboard"')
    .json({
      jsonrpc: '2.0',
      error: {
        code: -32001,
        message:
          'Unauthorized. Connect with an AgentBoard agent API token: Authorization: Bearer <token>',
      },
      id: null,
    });
}

/**
 * Hosted Model Context Protocol endpoint (Streamable HTTP, stateless). Any
 * MCP-capable AI client can connect with a board agent's API token and use
 * the same tools as the stdio server. A fresh server/transport per POST keeps
 * it compatible with serverless invocations.
 */
mcpRouter.post('/', mcpRateLimiter, async (req, res) => {
  const user = req.user;
  if (!user || user.kind !== 'AGENT') {
    unauthorized(res);
    return;
  }

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  const server = createAgentBoardMcpServer(createAgentBoardToolClient(user));

  res.on('close', () => {
    void transport.close();
    void server.close();
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error('MCP request failed:', err);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal MCP server error' },
        id: null,
      });
    }
  }
});

mcpRouter.all('/', (_req, res) => {
  res
    .status(405)
    .set('Allow', 'POST')
    .json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed. Send JSON-RPC requests with POST /mcp.' },
      id: null,
    });
});
