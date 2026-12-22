import { createHash } from 'node:crypto';

import bcrypt from 'bcryptjs';
import type { CookieOptions, RequestHandler } from 'express';
import { jwtVerify, SignJWT } from 'jose';

import type { UserKind } from '../generated/prisma/enums.js';
import { AppError } from './errors.js';
import { env } from './env.js';
import { prisma } from './prisma.js';

export const SESSION_COOKIE = 'agentboard_session';

const secret = new TextEncoder().encode(env.JWT_SECRET);
const sessionTtlSeconds = env.SESSION_TTL_DAYS * 24 * 60 * 60;
const BCRYPT_ROUNDS = env.NODE_ENV === 'test' ? 4 : 12;

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  kind: UserKind;
}

export const publicUserSelect = {
  id: true,
  email: true,
  name: true,
  kind: true,
  createdAt: true,
} as const;

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function hashApiToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface SessionTokenPayload {
  userId: string;
  sessionVersion: number;
}

export async function createSessionToken(userId: string, sessionVersion = 0): Promise<string> {
  return new SignJWT({ sv: sessionVersion })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${sessionTtlSeconds}s`)
    .sign(secret);
}

export async function readSessionToken(token: string): Promise<SessionTokenPayload | null> {
  try {
    const { payload } = await jwtVerify(token, secret, { algorithms: ['HS256'] });
    if (typeof payload.sub !== 'string') return null;

    // Tokens issued before sessionVersion existed default to version 0, so
    // existing 7-day sessions survive the rollout.
    const sessionVersion =
      typeof payload.sv === 'number' && Number.isInteger(payload.sv) && payload.sv >= 0
        ? payload.sv
        : 0;
    return { userId: payload.sub, sessionVersion };
  } catch {
    return null;
  }
}

export function sessionCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    path: '/',
    maxAge: sessionTtlSeconds * 1000,
  };
}

export async function resolveUserFromToken(
  token: string,
  allowApiToken: boolean,
): Promise<AuthUser | null> {
  const session = await readSessionToken(token);
  if (session) {
    const user = await prisma.user.findUnique({
      where: { id: session.userId },
      select: { id: true, email: true, name: true, kind: true, sessionVersion: true },
    });
    if (!user) return null;

    // A session JWT is only valid while its embedded version matches the
    // database. Sign-out and password reset increment sessionVersion, which
    // revokes copied cookies/tokens immediately.
    if (user.kind !== 'HUMAN' || user.sessionVersion !== session.sessionVersion) {
      return null;
    }
    return { id: user.id, email: user.email, name: user.name, kind: user.kind };
  }

  if (!allowApiToken) return null;

  // Agent API tokens are opaque random strings; only their SHA-256 hash is stored.
  return prisma.user.findUnique({
    where: { apiTokenHash: hashApiToken(token) },
    select: { id: true, email: true, name: true, kind: true },
  });
}

export async function revokeUserSessions(userId: string): Promise<void> {
  await prisma.user.update({
    where: { id: userId },
    data: { sessionVersion: { increment: 1 } },
  });
}

/**
 * Populates req.user when a valid session cookie, JWT bearer token or agent API
 * token is present. Does not reject anonymous requests.
 */
export const authenticate: RequestHandler = async (req, _res, next) => {
  try {
    const header = req.headers.authorization;
    const bearer = header?.startsWith('Bearer ') ? header.slice(7).trim() : null;
    const cookieToken = req.cookies?.[SESSION_COOKIE] as string | undefined;

    let user: AuthUser | null = null;
    if (bearer) {
      user = await resolveUserFromToken(bearer, true);
    } else if (cookieToken) {
      user = await resolveUserFromToken(cookieToken, false);
    }

    if (user) req.user = user;
    next();
  } catch (err) {
    next(err);
  }
};

export const requireAuth: RequestHandler = (req, _res, next) => {
  if (!req.user) {
    next(new AppError(401, 'UNAUTHENTICATED', 'You must be signed in'));
    return;
  }
  next();
};
