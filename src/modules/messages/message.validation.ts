import { z } from 'zod';

export const MAX_MESSAGE_LENGTH = 4000;
export const DEFAULT_MESSAGES_LIMIT = 50;
export const MAX_MESSAGES_LIMIT = 100;

const uuidSchema = z.string().uuid('Must be a valid UUID');

export const messageChatParamsSchema = z.object({
  chatId: uuidSchema,
});

export const messageReadParamsSchema = z.object({
  chatId: uuidSchema,
  messageId: z.string().trim().min(1, 'messageId is required').max(128, 'messageId is too long'),
});

export const sendMessageBodySchema = z.object({
  senderId: uuidSchema,
  text: z
    .string({ required_error: 'text is required' })
    .transform((value) => value.trim())
    .refine((value) => value.length > 0, 'Message text cannot be empty or whitespace-only')
    .refine(
      (value) => value.length <= MAX_MESSAGE_LENGTH,
      `Message text cannot exceed ${MAX_MESSAGE_LENGTH} characters`,
    ),
});

export const getMessagesQuerySchema = z.object({
  userId: uuidSchema.optional(),
  limit: z.coerce
    .number()
    .int('limit must be an integer')
    .min(1, 'limit must be at least 1')
    .max(MAX_MESSAGES_LIMIT, `limit cannot exceed ${MAX_MESSAGES_LIMIT}`)
    .default(DEFAULT_MESSAGES_LIMIT),
  beforeMessageId: z
    .string()
    .trim()
    .min(1, 'beforeMessageId cannot be empty')
    .max(128, 'beforeMessageId is too long')
    .optional(),
});

export const markMessageReadBodySchema = z.object({
  userId: uuidSchema,
});
