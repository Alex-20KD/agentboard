import { env } from './lib/env.js';
import { createAgentBoardServer } from './prod.js';

const server = createAgentBoardServer();

server.listen(env.PORT, () => {
  console.log(`AgentBoard API listening on http://localhost:${env.PORT}`);
  console.log(`AgentBoard realtime listening on ws://localhost:${env.PORT}/ws`);
});
