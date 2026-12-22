import { createHash } from 'node:crypto';

import { prisma } from './prisma.js';

const MAX_MESSAGE_LENGTH = 1000;
const MAX_STACK_LENGTH = 4000;

/** Removes credentials that may appear in connection strings or headers. */
function redact(text: string): string {
  return text
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgresql://<redacted>')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer <redacted>');
}

/** Collapses volatile values (ids, numbers) so the same bug groups together. */
function normalizeForFingerprint(value: string): string {
  return value
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
    .replace(/\b\d+\b/g, ':n')
    .replace(/\s+/g, ' ')
    .trim();
}

export function fingerprintServerError(err: unknown, method?: string, path?: string): string {
  const name = err instanceof Error ? err.name : 'Error';
  const message = err instanceof Error ? err.message : String(err);
  const frame =
    err instanceof Error ? ((err.stack ?? '').split('\n')[1]?.trim() ?? '') : '';
  const normalizedFrame = frame.replace(/:\d+:\d+\)?$/, '');
  return createHash('sha256')
    .update(
      [
        name,
        normalizeForFingerprint(message),
        method ?? '',
        path ?? '',
        normalizedFrame,
      ].join('\n'),
    )
    .digest('hex');
}

export interface ServerErrorContext {
  method?: string;
  path?: string;
}

/**
 * Persists an unhandled server error in Postgres, grouped by a stable
 * fingerprint so repeated failures increment `count` instead of flooding the
 * table. Never throws: error reporting must not mask the original failure.
 */
export async function recordServerError(
  err: unknown,
  context: ServerErrorContext = {},
): Promise<void> {
  try {
    const name = (err instanceof Error ? err.name : 'Error').slice(0, 120);
    const rawMessage = err instanceof Error ? err.message : String(err);
    const message = redact(rawMessage).slice(0, MAX_MESSAGE_LENGTH) || name;
    const stack =
      err instanceof Error && err.stack ? redact(err.stack).slice(0, MAX_STACK_LENGTH) : null;
    const method = context.method ? context.method.slice(0, 10) : null;
    const path = context.path ? redact(context.path).slice(0, 500) : null;
    const fingerprint = fingerprintServerError(err, context.method, context.path);
    const now = new Date();

    await prisma.errorEvent.upsert({
      where: { fingerprint },
      create: {
        fingerprint,
        name,
        message,
        stack,
        method,
        path,
        firstSeenAt: now,
        lastSeenAt: now,
      },
      update: {
        name,
        message,
        stack,
        method,
        path,
        count: { increment: 1 },
        lastSeenAt: now,
        // A resolved error that happens again is reopened automatically.
        resolvedAt: null,
      },
    });
  } catch (recordError) {
    console.error('Failed to persist server error:', recordError);
  }
}
