import { createHash, randomBytes } from 'node:crypto';

import { env } from './env.js';
import { prisma } from './prisma.js';

export type EmailTokenKind = 'EMAIL_VERIFICATION' | 'PASSWORD_RESET';

export const EMAIL_TOKEN_TTL_MS: Record<EmailTokenKind, number> = {
  EMAIL_VERIFICATION: 24 * 60 * 60 * 1000,
  PASSWORD_RESET: 30 * 60 * 1000,
};

export function emailDeliveryConfigured(): boolean {
  return Boolean(env.RESEND_API_KEY && env.EMAIL_FROM);
}

export function hashEmailToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function appLink(path: string): string {
  const base = env.CLIENT_ORIGIN.replace(/\/+$/, '');
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

/**
 * Issues a new single-use email token. Any previous unused token of the same
 * kind for this user is invalidated so only the newest link works.
 */
export async function issueEmailToken(userId: string, kind: EmailTokenKind): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + EMAIL_TOKEN_TTL_MS[kind]);

  await prisma.$transaction([
    prisma.emailToken.deleteMany({ where: { userId, type: kind } }),
    prisma.emailToken.create({
      data: { userId, type: kind, tokenHash: hashEmailToken(token), expiresAt },
    }),
  ]);

  return token;
}

interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

async function sendEmail(message: EmailMessage): Promise<boolean> {
  if (!emailDeliveryConfigured()) return false;

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      console.error(
        `Email delivery failed: Resend returned ${response.status} ${detail.replace(/\s+/g, ' ').slice(0, 200)}`,
      );
      return false;
    }
    return true;
  } catch (err) {
    console.error('Email delivery failed:', err instanceof Error ? err.message : err);
    return false;
  }
}

export async function sendVerificationEmail(to: string, token: string): Promise<boolean> {
  const link = appLink(`/verify-email?token=${encodeURIComponent(token)}`);
  return sendEmail({
    to,
    subject: 'Verify your AgentBoard email',
    text: [
      'Welcome to AgentBoard!',
      '',
      'Verify your email address by opening this link (valid for 24 hours):',
      link,
      '',
      'If you did not create an account, you can ignore this email.',
    ].join('\n'),
    html: [
      '<p>Welcome to AgentBoard!</p>',
      '<p>Verify your email address by opening this link (valid for 24 hours):</p>',
      `<p><a href="${link}">Verify my email</a></p>`,
      '<p>If you did not create an account, you can ignore this email.</p>',
    ].join(''),
  });
}

export async function sendPasswordResetEmail(to: string, token: string): Promise<boolean> {
  const link = appLink(`/reset-password?token=${encodeURIComponent(token)}`);
  return sendEmail({
    to,
    subject: 'Reset your AgentBoard password',
    text: [
      'We received a request to reset your AgentBoard password.',
      '',
      'Choose a new password using this link (valid for 30 minutes):',
      link,
      '',
      'If you did not request this, you can ignore this email; your password will not change.',
    ].join('\n'),
    html: [
      '<p>We received a request to reset your AgentBoard password.</p>',
      '<p>Choose a new password using this link (valid for 30 minutes):</p>',
      `<p><a href="${link}">Choose a new password</a></p>`,
      '<p>If you did not request this, you can ignore this email; your password will not change.</p>',
    ].join(''),
  });
}
