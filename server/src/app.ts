import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';

import { authenticate } from './lib/auth.js';
import { env } from './lib/env.js';
import { errorHandler, notFoundHandler } from './lib/errors.js';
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

  app.use(
    cors({
      origin: env.CLIENT_ORIGIN,
      credentials: true,
    }),
  );
  app.use(express.json());
  app.use(cookieParser());
  app.use(authenticate);

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'agentboard-api',
      timestamp: new Date().toISOString(),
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
