import cors from 'cors';
import express, { Express } from 'express';
import helmet from 'helmet';
import { getRuntimeConfig } from './config/env';
import { errorMiddleware } from './middleware/error.middleware';
import { notFoundMiddleware } from './middleware/not-found.middleware';
import { chatRouter } from './modules/chats/chat.routes';
import { messageRouter } from './modules/messages/message.routes';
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

  app.get('/health', (_req, res) => {
    sendSuccess(res, { status: 'ok' }, 200);
  });

  app.use(chatRouter);
  app.use(messageRouter);

  app.use(notFoundMiddleware);
  app.use(errorMiddleware);

  return app;
}

export const app = createApp();
