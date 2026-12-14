import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { getEnv } from './env';
import { logger } from '../utils/logger';

let pool: Pool | null = null;

function shouldUseSsl(connectionString: string, nodeEnv: string): boolean {
  if (connectionString.includes('sslmode=disable')) {
    return false;
  }

  return (
    nodeEnv === 'production' ||
    connectionString.includes('sslmode=require') ||
    connectionString.includes('neon.tech')
  );
}

export function getPool(): Pool {
  if (!pool) {
    const env = getEnv();
    const useSsl = shouldUseSsl(env.DATABASE_URL, env.NODE_ENV);

    pool = new Pool({
      connectionString: env.DATABASE_URL,
      ssl: useSsl ? { rejectUnauthorized: true } : undefined,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });

    pool.on('error', (error: Error) => {
      logger.error('Unexpected PostgreSQL pool error', { message: error.message });
    });
  }

  return pool;
}

export async function query<T extends QueryResultRow>(
  text: string,
  params: readonly unknown[] = [],
): Promise<QueryResult<T>> {
  return getPool().query<T>(text, [...params]);
}

export async function withTransaction<T>(
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await getPool().connect();

  try {
    await client.query('BEGIN');
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      logger.error('Failed to rollback PostgreSQL transaction', {
        message: rollbackError instanceof Error ? rollbackError.message : 'Unknown error',
      });
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function checkDatabaseConnection(): Promise<void> {
  await query('SELECT 1');
}

export async function closeDatabasePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
