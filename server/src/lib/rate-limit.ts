import { createHash } from 'node:crypto';

import type { Request, RequestHandler } from 'express';

import { env } from './env.js';
import { AppError } from './errors.js';
import { prisma } from './prisma.js';

/**
 * Fixed-window rate limiter backed by PostgreSQL. It stores only a SHA-256
 * digest of (scope, identifier, window) plus a counter, so it works across
 * serverless instances without keeping raw IPs or emails in the table.
 */

export function clientIp(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

interface RateLimitOptions {
  scope: string;
  windowMs: number;
  max: number | (() => number);
  identifier?: (req: Request) => string;
  message?: string;
  /** Set false for a secondary limiter so it does not overwrite the headers of the primary one. */
  emitHeaders?: boolean;
}

function bucketKey(scope: string, identifier: string, windowStart: number): string {
  return createHash('sha256')
    .update(`${scope}:${identifier}:${windowStart}:${env.JWT_SECRET}`)
    .digest('hex');
}

function normalizeEmailIdentifier(req: Request): string {
  const raw = (req.body as { email?: unknown } | undefined)?.email;
  if (typeof raw === 'string' && raw.trim()) return raw.trim().toLowerCase().slice(0, 254);
  return clientIp(req);
}

export function rateLimit({
  scope,
  windowMs,
  max,
  identifier = clientIp,
  message = 'Too many requests. Please try again later.',
  emitHeaders = true,
}: RateLimitOptions): RequestHandler {
  return async (req, res, next) => {
    if (!env.RATE_LIMIT_ENABLED) {
      next();
      return;
    }

    const limit = typeof max === 'function' ? max() : max;
    const now = Date.now();
    const windowStart = Math.floor(now / windowMs) * windowMs;
    const resetAt = new Date(windowStart + windowMs);
    const key = bucketKey(scope, identifier(req), windowStart);

    try {
      const rows = await prisma.$queryRaw<Array<{ count: number; resetAt: Date }>>`
        INSERT INTO "RateLimitBucket" ("key", "count", "resetAt")
        VALUES (${key}, 1, ${resetAt})
        ON CONFLICT ("key") DO UPDATE
          SET "count" = "RateLimitBucket"."count" + 1
        RETURNING "count", "resetAt"
      `;
      const row = rows[0];
      if (!row) {
        next();
        return;
      }

      const count = Number(row.count);
      const resetSeconds = Math.max(
        1,
        Math.ceil((new Date(row.resetAt).getTime() - Date.now()) / 1000),
      );

      if (emitHeaders) {
        res.setHeader('X-RateLimit-Limit', String(limit));
        res.setHeader('X-RateLimit-Remaining', String(Math.max(0, limit - count)));
        res.setHeader('X-RateLimit-Reset', String(resetSeconds));
      }

      if (count > limit) {
        if (!emitHeaders) {
          res.setHeader('X-RateLimit-Limit', String(limit));
          res.setHeader('X-RateLimit-Remaining', '0');
          res.setHeader('X-RateLimit-Reset', String(resetSeconds));
        }
        res.setHeader('Retry-After', String(resetSeconds));
        next(new AppError(429, 'RATE_LIMITED', message));
        return;
      }

      // Occasionally purge rows from finished windows; this keeps the table
      // tiny without a scheduled job.
      if (Math.random() < 0.01) {
        void prisma.rateLimitBucket
          .deleteMany({ where: { resetAt: { lt: new Date() } } })
          .catch(() => {});
      }
      next();
    } catch (err) {
      // A broken limiter must not take down authentication. The failing
      // operation (e.g. a DB query) will still surface its own error.
      console.error('Rate limit store failed; allowing request:', err);
      next();
    }
  };
}

export function loginAccountIdentifier(req: Request): string {
  return normalizeEmailIdentifier(req);
}
