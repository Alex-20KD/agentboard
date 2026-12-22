import { timingSafeEqual } from 'node:crypto';

import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';

import { resetDemoData } from '../lib/demo.js';
import { env } from '../lib/env.js';
import { AppError } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';

export const adminRouter = Router();

function hasValidCronSecret(req: Request): boolean {
  const expected = env.CRON_SECRET;
  const header = req.headers.authorization;
  if (!expected || !header?.startsWith('Bearer ')) return false;

  const provided = Buffer.from(header.slice(7).trim());
  const wanted = Buffer.from(expected);
  return provided.length === wanted.length && timingSafeEqual(provided, wanted);
}

const requireCronSecret: RequestHandler = (req, _res, next) => {
  if (!hasValidCronSecret(req)) {
    throw new AppError(401, 'UNAUTHORIZED', 'A valid cron secret is required');
  }
  next();
};

/**
 * Local development and tests only. Resets the pristine demo seed. The
 * `/api/admin/reset-demo` endpoint is disabled in production so real accounts
 * and boards are never wiped.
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

/**
 * Unhandled server errors captured by the API error handler, grouped by
 * fingerprint. Consumed by the GitHub Actions ops monitor and on-call scripts
 * with `Authorization: Bearer $CRON_SECRET`.
 */
adminRouter.get('/errors', requireCronSecret, async (req, res) => {
  const status =
    req.query.status === 'all' || req.query.status === 'resolved'
      ? req.query.status
      : 'unresolved';
  const where =
    status === 'all'
      ? undefined
      : { resolvedAt: status === 'resolved' ? { not: null } : null };

  const [errors, unresolved, resolved] = await Promise.all([
    prisma.errorEvent.findMany({
      where,
      orderBy: { lastSeenAt: 'desc' },
      take: 50,
    }),
    prisma.errorEvent.count({ where: { resolvedAt: null } }),
    prisma.errorEvent.count({ where: { resolvedAt: { not: null } } }),
  ]);

  res.json({
    status,
    checkedAt: new Date().toISOString(),
    counts: { unresolved, resolved },
    errors,
  });
});

const resolveErrorsSchema = z
  .object({
    id: z.uuid().optional(),
  })
  .default({});

/**
 * Marks one error group (by id) or every unresolved error group as resolved
 * once the underlying bug is fixed. A recurring error reopens automatically.
 */
adminRouter.post('/errors/resolve', requireCronSecret, async (req, res) => {
  const { id } = resolveErrorsSchema.parse(req.body ?? {});
  const now = new Date();

  if (id) {
    const existing = await prisma.errorEvent.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!existing) {
      throw new AppError(404, 'ERROR_NOT_FOUND', 'Error event not found');
    }
    const result = await prisma.errorEvent.updateMany({
      where: { id, resolvedAt: null },
      data: { resolvedAt: now },
    });
    res.json({ resolved: result.count });
    return;
  }

  const result = await prisma.errorEvent.updateMany({
    where: { resolvedAt: null },
    data: { resolvedAt: now },
  });
  res.json({ resolved: result.count });
});
