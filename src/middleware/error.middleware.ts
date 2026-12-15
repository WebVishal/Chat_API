import { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { ApiError, ErrorCode } from '../utils/ApiError';
import { logger } from '../utils/logger';
import { recordUnhandledError } from '../utils/metrics';

interface PgLikeError extends Error {
  code?: string;
}

interface FirestoreLikeError extends Error {
  code?: number | string;
}

function isMalformedJsonError(error: unknown): boolean {
  if (!(error instanceof SyntaxError)) {
    return false;
  }

  return 'status' in error && (error as SyntaxError & { status?: unknown }).status === 400;
}

function mapPgError(error: PgLikeError): ApiError | null {
  const code = error.code;
  if (!code) {
    return null;
  }

  if (code === '22P02') {
    return ApiError.badRequest('Invalid identifier format', undefined, 'VALIDATION_ERROR');
  }

  if (code === '23503') {
    return ApiError.notFound('Referenced resource does not exist');
  }

  if (code === '23505') {
    return ApiError.conflict('Resource already exists');
  }

  if (
    code.startsWith('08') ||
    code.startsWith('57') ||
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT' ||
    code === 'ENOTFOUND'
  ) {
    return ApiError.database('Database connection error');
  }

  return null;
}

function isFirestoreError(error: unknown): error is FirestoreLikeError {
  if (!(error instanceof Error)) {
    return false;
  }

  const candidate = error as FirestoreLikeError;
  const numericGrpcCode =
    typeof candidate.code === 'number' && candidate.code >= 1 && candidate.code <= 16;
  const firestorePrefix =
    typeof candidate.code === 'string' && candidate.code.startsWith('firestore/');

  return numericGrpcCode || firestorePrefix;
}

export function errorMiddleware(
  error: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  let apiError: ApiError;

  const mappedPgError = error instanceof Error ? mapPgError(error as PgLikeError) : null;

  if (error instanceof ApiError) {
    apiError = error;
  } else if (error instanceof ZodError) {
    const details = error.issues.map((issue) => ({
      field: issue.path.join('.') || 'request',
      message: issue.message,
    }));
    apiError = ApiError.badRequest('Validation failed', details, 'VALIDATION_ERROR');
  } else if (isMalformedJsonError(error)) {
    apiError = ApiError.badRequest('Malformed JSON request body', undefined, 'INVALID_JSON');
  } else if (mappedPgError) {
    apiError = mappedPgError;
  } else if (isFirestoreError(error)) {
    apiError = ApiError.firestore();
  } else {
    apiError = ApiError.internal();
  }

  if (apiError.statusCode >= 500) {
    recordUnhandledError();
    logger.error('Unhandled request error', {
      method: req.method,
      path: req.originalUrl,
      statusCode: apiError.statusCode,
      code: apiError.code,
      errorName: error instanceof Error ? error.name : 'UnknownError',
      errorMessage: error instanceof Error ? error.message : String(error),
    });
  }

  const payload: {
    success: false;
    error: {
      code: ErrorCode;
      message: string;
      details?: unknown;
    };
  } = {
    success: false,
    error: {
      code: apiError.code,
      message: apiError.message,
      ...(apiError.details !== undefined ? { details: apiError.details } : {}),
    },
  };

  res.status(apiError.statusCode).json(payload);
}
