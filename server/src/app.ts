import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';

import { authenticate } from './lib/auth.js';
import { env } from './lib/env.js';
import { errorHandler, notFoundHandler } from './lib/errors.js';
import { prisma } from './lib/prisma.js';
import { rateLimit } from './lib/rate-limit.js';
import { adminRouter } from './routes/admin.js';
import { agentsRouter } from './routes/agents.js';
import { authRouter } from './routes/auth.js';
import { boardsRouter } from './routes/boards.js';
import { mcpRouter } from './routes/mcp.js';
import { tasksRouter } from './routes/tasks.js';

export function createApp() {
  const app = express();

  if (env.NODE_ENV === 'production') {
    app.set('trust proxy', 1);
  }

  // API responses never render HTML, so lock them down with a deny-all CSP.
  // The static web app gets its own CSP and security headers from vercel.json.
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'none'"],
        },
      },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      frameguard: { action: 'deny' },
      hsts:
        env.NODE_ENV === 'production'
          ? { maxAge: 15552000, includeSubDomains: true }
          : false,
    }),
  );
  app.use(
    cors({
      origin: env.CLIENT_ORIGIN,
      credentials: true,
    }),
  );
  app.use(express.json());
  app.use(cookieParser());
  app.use(
    rateLimit({
      scope: 'api',
      windowMs: 60_000,
      max: () => env.RATE_LIMIT_API_MAX,
      message: 'Too many requests. Please slow down and try again shortly.',
    }),
  );
  app.use(authenticate);

  app.get('/api/health', async (_req, res) => {
    let database: 'ok' | 'error' = 'ok';
    try {
      await prisma.$queryRaw`SELECT 1`;
    } catch (error) {
      database = 'error';
      console.error('Health check database probe failed:', error);
    }

    const healthy = database === 'ok';
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'error',
      service: 'agentboard-api',
      timestamp: new Date().toISOString(),
      checks: { database },
    });
  });

  app.use('/api/admin', adminRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/boards/:boardId/agents', agentsRouter);
  app.use('/api/boards', boardsRouter);
  app.use('/api/tasks', tasksRouter);
  app.use('/mcp', mcpRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
