import { Server } from 'http';
import { app } from './app';
import { checkDatabaseConnection, closeDatabasePool } from './config/database';
import { getEnv } from './config/env';
import { initializeFirebase } from './config/firebase';
import { logger } from './utils/logger';

let server: Server | null = null;

async function startServer(): Promise<void> {
  const env = getEnv();

  await checkDatabaseConnection();
  logger.info('Connected to Neon PostgreSQL');

  initializeFirebase();
  logger.info('Initialized Firebase Admin SDK');

  server = app.listen(env.PORT, () => {
    logger.info('Chat API server started', {
      port: env.PORT,
      environment: env.NODE_ENV,
    });
  });
}

async function shutdown(signal: string): Promise<void> {
  logger.info('Shutting down server', { signal });

  if (server) {
    await new Promise<void>((resolve, reject) => {
      server?.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
    server = null;
  }

  await closeDatabasePool();
  logger.info('Shutdown complete');
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

startServer().catch((error: unknown) => {
  logger.error('Failed to start server', {
    message: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
});
