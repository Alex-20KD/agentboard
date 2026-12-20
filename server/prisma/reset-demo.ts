import 'dotenv/config';

import {
  DEMO_EMAIL,
  DEMO_PASSWORD,
  demoAgentToken,
  resetDemoData,
} from '../src/lib/demo.js';
import { prisma } from '../src/lib/prisma.js';

async function main() {
  const { boardId, boardName } = await resetDemoData();
  console.log(`Reset demo data: board "${boardName}" (${boardId}).`);
  console.log(`Demo login: ${DEMO_EMAIL} / ${DEMO_PASSWORD}`);
  console.log(`Agent API token: ${demoAgentToken()}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
