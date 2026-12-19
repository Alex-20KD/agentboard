import { createServer } from 'node:http';

import { createApp } from './app.js';
import { env } from './lib/env.js';
import { attachRealtime } from './lib/realtime.js';

const app = createApp();
const server = createServer(app);
attachRealtime(server);

server.listen(env.PORT, () => {
  console.log(`AgentBoard API listening on http://localhost:${env.PORT}`);
  console.log(`AgentBoard realtime listening on ws://localhost:${env.PORT}/ws`);
});
