import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { validate } from '../../middleware/validate.middleware';
import { asyncHandler } from '../../utils/asyncHandler';
import { messageController } from './message.controller';
import {
  getMessagesQuerySchema,
  markMessageReadBodySchema,
  messageChatParamsSchema,
  messageReadParamsSchema,
  sendMessageBodySchema,
} from './message.validation';

const rateLimitWindowMs = Number(process.env.SEND_MESSAGE_RATE_LIMIT_WINDOW_MS ?? 60_000);
const rateLimitMax = Number(process.env.SEND_MESSAGE_RATE_LIMIT_MAX ?? 60);

const sendMessageRateLimiter = rateLimit({
  windowMs: Number.isFinite(rateLimitWindowMs) && rateLimitWindowMs > 0 ? rateLimitWindowMs : 60_000,
  max: Number.isFinite(rateLimitMax) && rateLimitMax > 0 ? rateLimitMax : 60,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
  message: {
    success: false,
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many messages sent. Please slow down and try again shortly.',
    },
  },
});

export const messageRouter = Router();

messageRouter.post(
  '/chat/:chatId/message/send',
  sendMessageRateLimiter,
  validate({ params: messageChatParamsSchema, body: sendMessageBodySchema }),
  asyncHandler(messageController.sendMessage),
);

messageRouter.get(
  '/chat/:chatId/messages',
  validate({ params: messageChatParamsSchema, query: getMessagesQuerySchema }),
  asyncHandler(messageController.getMessages),
);

messageRouter.post(
  '/chat/:chatId/message/:messageId/read',
  validate({ params: messageReadParamsSchema, body: markMessageReadBodySchema }),
  asyncHandler(messageController.markAsRead),
);
