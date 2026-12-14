import { Response } from 'express';

export interface ApiSuccessResponse<T, M = undefined> {
  success: true;
  data: T;
  meta?: M;
}

export function sendSuccess<T, M = undefined>(
  res: Response,
  data: T,
  statusCode = 200,
  meta?: M,
): void {
  const payload: ApiSuccessResponse<T, M> = {
    success: true,
    data,
    ...(meta !== undefined ? { meta } : {}),
  };

  res.status(statusCode).json(payload);
}
