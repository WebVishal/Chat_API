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

const sendMessageRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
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
