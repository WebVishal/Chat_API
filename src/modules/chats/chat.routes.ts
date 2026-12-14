import { Router } from 'express';
import { validate } from '../../middleware/validate.middleware';
import { asyncHandler } from '../../utils/asyncHandler';
import { chatController } from './chat.controller';
import {
  chatIdParamsSchema,
  createChatBodySchema,
  updateLastSeenBodySchema,
  userIdParamsSchema,
} from './chat.validation';

export const chatRouter = Router();

chatRouter.post(
  '/chat/create',
  validate({ body: createChatBodySchema }),
  asyncHandler(chatController.createChat),
);

chatRouter.post(
  '/chat/:chatId/lastseen',
  validate({ params: chatIdParamsSchema, body: updateLastSeenBodySchema }),
  asyncHandler(chatController.updateLastSeen),
);

chatRouter.get(
  '/user/:userId/chats',
  validate({ params: userIdParamsSchema }),
  asyncHandler(chatController.listUserChats),
);
