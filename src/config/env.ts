import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

function normalizePrivateKey(rawKey: string): string {
  let normalized = rawKey.trim();

  // Strip a trailing comma if copied directly from a Firebase service account JSON file.
  if (normalized.endsWith(',')) {
    normalized = normalized.slice(0, -1).trim();
  }

  // Strip matching outer single or double quotes (including multiline values).
  if (
    (normalized.startsWith('"') && normalized.endsWith('"')) ||
    (normalized.startsWith("'") && normalized.endsWith("'"))
  ) {
    normalized = normalized.slice(1, -1);
  }

  normalized = normalized
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();

  return normalized;
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  DATABASE_URL: z
    .string()
    .min(1, 'DATABASE_URL is required')
    .refine(
      (value) => value.startsWith('postgres://') || value.startsWith('postgresql://'),
      'DATABASE_URL must be a valid PostgreSQL connection string',
    ),
  FIREBASE_PROJECT_ID: z.string().min(1, 'FIREBASE_PROJECT_ID is required'),
  FIREBASE_CLIENT_EMAIL: z
    .string()
    .email('FIREBASE_CLIENT_EMAIL must be a valid service account email'),
  FIREBASE_PRIVATE_KEY: z
    .string()
    .min(1, 'FIREBASE_PRIVATE_KEY is required')
    .transform(normalizePrivateKey)
    .refine(
      (value) => value.includes('BEGIN PRIVATE KEY') && value.includes('END PRIVATE KEY'),
      'FIREBASE_PRIVATE_KEY must be a valid PEM private key',
    ),
  CORS_ORIGIN: z.string().min(1).default('http://localhost:3000'),
});

export type EnvConfig = z.infer<typeof envSchema>;

let cachedEnv: EnvConfig | null = null;

export function validateEnv(source: NodeJS.ProcessEnv = process.env): EnvConfig {
  const parsed = envSchema.safeParse(source);

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  return parsed.data;
}

export function getEnv(): EnvConfig {
  if (!cachedEnv) {
    cachedEnv = validateEnv(process.env);
  }
  return cachedEnv;
}

export function getRuntimeConfig(): {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  corsOrigin: string;
} {
  const rawNodeEnv = process.env.NODE_ENV;
  const nodeEnv =
    rawNodeEnv === 'production' || rawNodeEnv === 'test' || rawNodeEnv === 'development'
      ? rawNodeEnv
      : 'development';

  const parsedPort = Number(process.env.PORT ?? 5000);
  const port =
    Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 5000;
  const corsOrigin = process.env.CORS_ORIGIN?.trim() || 'http://localhost:3000';

  return { nodeEnv, port, corsOrigin };
}

export function resetEnvCache(): void {
  cachedEnv = null;
}
