#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { AgentBoardClient } from './client.js';
import { createAgentBoardMcpServer } from './server.js';

const token = process.env.AGENTBOARD_API_TOKEN?.trim();
if (!token) {
  console.error(
    'AGENTBOARD_API_TOKEN is required. Use the API token of an agent that is a member of your board ' +
      '(the local seed prints it when you run `pnpm --filter server db:seed`).',
  );
  process.exit(1);
}

const apiUrl = process.env.AGENTBOARD_API_URL?.trim() || 'http://localhost:4000';
const client = new AgentBoardClient({ apiUrl, token });
const server = createAgentBoardMcpServer(client);
const transport = new StdioServerTransport();

await server.connect(transport);
console.error(`AgentBoard MCP server connected over stdio (API: ${apiUrl})`);
