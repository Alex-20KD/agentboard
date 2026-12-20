import { afterAll } from 'vitest';

import { resolveTestDatabaseUrl } from './global-setup.js';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = resolveTestDatabaseUrl();
process.env.JWT_SECRET = 'test-secret-that-is-long-enough-for-validation-0123456789';
process.env.CLIENT_ORIGIN = 'http://localhost:5173';
process.env.CRON_SECRET = 'test-cron-secret-that-is-long-enough';

afterAll(async () => {
  const { prisma } = await import('../src/lib/prisma.js');
  await prisma.$disconnect();
});
