import 'dotenv/config';

import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  CLIENT_ORIGIN: z.string().url().default('http://localhost:5173'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REALTIME_DATABASE_URL: z.string().min(1).optional(),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(7),
  LOCK_TTL_MINUTES: z.coerce.number().int().min(1).max(1440).default(30),
  CRON_SECRET: z.string().min(16, 'CRON_SECRET must be at least 16 characters').optional(),
  // OAuth sign-in. A provider is enabled only when both its id and secret are
  // set; configuring just one half is treated as a deployment error.
  GITHUB_CLIENT_ID: z.string().min(1).optional(),
  GITHUB_CLIENT_SECRET: z.string().min(1).optional(),
  GOOGLE_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
  // Public origin that serves `/api/auth/<provider>/callback`. Defaults to
  // CLIENT_ORIGIN because production serves the API and web app together.
  OAUTH_CALLBACK_BASE_URL: z.string().url().optional(),
});

const parsed = envSchema.superRefine((value, ctx) => {
  const pairs = [
    ['GITHUB', value.GITHUB_CLIENT_ID, value.GITHUB_CLIENT_SECRET],
    ['GOOGLE', value.GOOGLE_CLIENT_ID, value.GOOGLE_CLIENT_SECRET],
  ] as const;

  for (const [provider, id, secret] of pairs) {
    if (Boolean(id) !== Boolean(secret)) {
      ctx.addIssue({
        code: 'custom',
        path: [id ? `${provider}_CLIENT_SECRET` : `${provider}_CLIENT_ID`],
        message: `${provider}_CLIENT_ID and ${provider}_CLIENT_SECRET must be set together`,
      });
    }
  }
}).safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment configuration:');
  for (const issue of parsed.error.issues) {
    console.error(`  - ${issue.path.join('.')}: ${issue.message}`);
  }
  process.exit(1);
}

export const env = parsed.data;
