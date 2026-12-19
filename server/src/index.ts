import { createApp } from './app.js';
import { env } from './lib/env.js';

const app = createApp();

app.listen(env.PORT, () => {
  console.log(`AgentBoard API listening on http://localhost:${env.PORT}`);
});
