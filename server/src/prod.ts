import { createServer, type Server } from 'node:http';

import { createApp } from './app.js';
import { attachRealtime } from './lib/realtime.js';

/**
 * Builds the complete AgentBoard HTTP server (REST API + `/ws` realtime hub)
 * without listening. Long-running hosts call `listen()` on it; serverless
 * platforms such as Vercel use it as their default-exported handler.
 */
export function createAgentBoardServer(): Server {
  const app = createApp();
  const server = createServer(app);
  attachRealtime(server);
  return server;
}
