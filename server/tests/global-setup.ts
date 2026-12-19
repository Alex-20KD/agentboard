import { execFileSync } from 'node:child_process';

import 'dotenv/config';

export function resolveTestDatabaseUrl(): string {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  const base =
    process.env.DATABASE_URL ??
    'postgresql://agentboard:agentboard@127.0.0.1:5432/agentboard?schema=public';
  const url = new URL(base);
  url.pathname = '/agentboard_test';
  return url.toString();
}

export default function globalSetup() {
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    stdio: 'pipe',
    env: { ...process.env, DATABASE_URL: resolveTestDatabaseUrl() },
  });
}
