import { DEMO_EMAIL, DEMO_PASSWORD, demoAgentToken, ensureDemoSeed } from '../src/lib/demo.js';
import { prisma } from '../src/lib/prisma.js';

async function main() {
  const result = await ensureDemoSeed();
  if (!result.seeded) {
    console.log('Seed already applied (demo user exists); skipping.');
    return;
  }
  console.log(`Seeded board "AgentBoard Launch" for ${DEMO_EMAIL} (password: ${DEMO_PASSWORD}).`);
  console.log(`Agent "Claude Agent" API token: ${demoAgentToken()}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
