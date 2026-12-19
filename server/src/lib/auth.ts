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

export async function createSessionToken(userId: string): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${sessionTtlSeconds}s`)
    .sign(secret);
}

export async function readSessionToken(token: string): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, secret, { algorithms: ['HS256'] });
    return typeof payload.sub === 'string' ? payload.sub : null;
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
  const userId = await readSessionToken(token);
  if (userId) {
    return prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true, kind: true },
    });
  }

  if (!allowApiToken) return null;

  // Agent API tokens are opaque random strings; only their SHA-256 hash is stored.
  return prisma.user.findUnique({
    where: { apiTokenHash: hashApiToken(token) },
    select: { id: true, email: true, name: true, kind: true },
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
