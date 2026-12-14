import { z } from 'zod';

const uuidSchema = z.string().uuid('Must be a valid UUID');

export const createChatBodySchema = z.object({
  userAId: uuidSchema,
  userBId: uuidSchema,
});

export const chatIdParamsSchema = z.object({
  chatId: uuidSchema,
});

export const userIdParamsSchema = z.object({
  userId: uuidSchema,
});

export const updateLastSeenBodySchema = z.object({
  userId: uuidSchema,
  messageId: z.string().trim().min(1, 'messageId is required').max(128, 'messageId is too long'),
});
