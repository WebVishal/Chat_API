import { NextFunction, Request, Response } from 'express';
import { onHttpRequestFinish, onHttpRequestStart } from '../utils/metrics';

function normalizePath(req: Request): string {
  const baseUrl = req.baseUrl || '';
  const routePath = typeof req.route?.path === 'string' ? req.route.path : req.path;
  return `${req.method} ${baseUrl}${routePath}`;
}

export function metricsMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.path === '/metrics' || req.path === '/metrics/json') {
    next();
    return;
  }

  const start = process.hrtime.bigint();
  onHttpRequestStart();

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
    onHttpRequestFinish(normalizePath(req), res.statusCode, durationMs);
  });

  next();
}
