import { Request, Response } from 'express';
import { z } from 'zod';
import { ApiError } from '../../utils/ApiError';
import { sendSuccess } from '../../utils/response';
import { readReceiptService, ReadReceiptService } from '../read-receipts/read-receipt.service';
import { messageService, MessageService } from './message.service';

const uuidSchema = z.string().uuid('userId must be a valid UUID');

function extractRequestUserId(req: Request): string {
  const queryUserId = typeof req.query.userId === 'string' ? req.query.userId : undefined;
  const headerUserId =
    typeof req.headers['x-user-id'] === 'string' ? req.headers['x-user-id'] : undefined;
  const candidate = queryUserId ?? headerUserId;

  if (!candidate) {
    throw ApiError.badRequest(
      'userId query parameter or x-user-id header is required for chat membership verification',
      undefined,
      'VALIDATION_ERROR',
    );
  }

  const parsed = uuidSchema.safeParse(candidate);
  if (!parsed.success) {
    throw ApiError.badRequest('userId must be a valid UUID', undefined, 'VALIDATION_ERROR');
  }

  return parsed.data;
}

export class MessageController {
  constructor(
    private readonly messages: MessageService = messageService,
    private readonly readReceipts: ReadReceiptService = readReceiptService,
  ) {}

  sendMessage = async (req: Request, res: Response): Promise<void> => {
    const { chatId } = req.params as { chatId: string };
    const { senderId, text } = req.body as { senderId: string; text: string };
    const result = await this.messages.sendMessage({ chatId, senderId, text });
    sendSuccess(res, result, 201);
  };

  getMessages = async (req: Request, res: Response): Promise<void> => {
    const { chatId } = req.params as { chatId: string };
    const userId = extractRequestUserId(req);
    const limit = Number(req.query.limit);
    const beforeMessageId =
      typeof req.query.beforeMessageId === 'string' ? req.query.beforeMessageId : undefined;

    const result = await this.messages.getMessages({
      chatId,
      userId,
      limit,
      beforeMessageId,
    });

    sendSuccess(res, result, 200);
  };

  markAsRead = async (req: Request, res: Response): Promise<void> => {
    const { chatId, messageId } = req.params as { chatId: string; messageId: string };
    const { userId } = req.body as { userId: string };

    const result = await this.readReceipts.markMessageAsRead({
      chatId,
      messageId,
      userId,
    });

    sendSuccess(res, result, 200);
  };
}

export const messageController = new MessageController();
