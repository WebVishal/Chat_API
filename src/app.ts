import cors from 'cors';
import express, { Express } from 'express';
import helmet from 'helmet';
import { getRuntimeConfig } from './config/env';
import { errorMiddleware } from './middleware/error.middleware';
import { metricsMiddleware } from './middleware/metrics.middleware';
import { notFoundMiddleware } from './middleware/not-found.middleware';
import { chatRouter } from './modules/chats/chat.routes';
import { messageRouter } from './modules/messages/message.routes';
import { userRouter } from './modules/users/user.routes';
import { formatPrometheusMetrics, getMetricsSnapshot } from './utils/metrics';
import { sendSuccess } from './utils/response';

export function createApp(): Express {
  const app = express();
  const { corsOrigin } = getRuntimeConfig();

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(
    cors({
      origin: corsOrigin.split(',').map((origin) => origin.trim()),
      methods: ['GET', 'POST', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'x-user-id'],
    }),
  );

  app.use(express.json({ limit: '64kb' }));
  app.use(metricsMiddleware);

  app.get('/health', (_req, res) => {
    sendSuccess(res, { status: 'ok' }, 200);
  });

  const metricsEnabled =
    process.env.ENABLE_METRICS === 'true' ||
    (process.env.ENABLE_METRICS !== 'false' && process.env.NODE_ENV !== 'production');

  if (metricsEnabled) {
    app.get('/metrics', (_req, res) => {
      res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
      res.status(200).send(formatPrometheusMetrics());
    });

    app.get('/metrics/json', (_req, res) => {
      sendSuccess(res, getMetricsSnapshot(), 200);
    });
  }

  app.use(userRouter);
  app.use(chatRouter);
  app.use(messageRouter);

  app.use(notFoundMiddleware);
  app.use(errorMiddleware);

  return app;
}

export const app = createApp();
