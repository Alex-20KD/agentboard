// Vercel Function entry point. All `/api/*` requests and `/ws` upgrades are
// rewritten here by vercel.json; the server is built beforehand by `pnpm build`.
import { createAgentBoardServer } from '../server/dist/prod.js';

const server = createAgentBoardServer();

export default server;
