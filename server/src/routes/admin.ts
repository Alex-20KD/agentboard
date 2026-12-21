import { timingSafeEqual } from 'node:crypto';

import { Router, type Request } from 'express';

import { resetDemoData } from '../lib/demo.js';
import { env } from '../lib/env.js';
import { AppError } from '../lib/errors.js';

export const adminRouter = Router();

function hasValidCronSecret(req: Request): boolean {
  const expected = env.CRON_SECRET;
  const header = req.headers.authorization;
  if (!expected || !header?.startsWith('Bearer ')) return false;

  const provided = Buffer.from(header.slice(7).trim());
  const wanted = Buffer.from(expected);
  return provided.length === wanted.length && timingSafeEqual(provided, wanted);
}

/**
 * Resets the public demo to its pristine seed. Vercel Cron calls this with
 * `Authorization: Bearer $CRON_SECRET`; the same guard protects manual calls.
 * Accepts GET (Vercel Cron) and POST.
 */
adminRouter.all('/reset-demo', async (req, res) => {
  if (env.NODE_ENV === 'production') {
    throw new AppError(404, 'NOT_FOUND', 'Not found');
  }
  if (!hasValidCronSecret(req)) {
    throw new AppError(401, 'UNAUTHORIZED', 'A valid cron secret is required');
  }

  const startedAt = Date.now();
  const { boardId, boardName } = await resetDemoData();
  res.json({
    status: 'ok',
    resetAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    board: { id: boardId, name: boardName },
  });
});
