import { Request, Response } from 'express';
import { sendSuccess } from '../../utils/response';
import { lastSeenService, LastSeenService } from '../last-seen/last-seen.service';
import { chatService, ChatService } from './chat.service';

export class ChatController {
  constructor(
    private readonly chats: ChatService = chatService,
    private readonly lastSeen: LastSeenService = lastSeenService,
  ) {}

  createChat = async (req: Request, res: Response): Promise<void> => {
    const { userAId, userBId } = req.body as { userAId: string; userBId: string };
    const result = await this.chats.createOrGetDirectChat({ userAId, userBId });
    sendSuccess(res, result, result.isNew ? 201 : 200);
  };

  updateLastSeen = async (req: Request, res: Response): Promise<void> => {
    const { chatId } = req.params as { chatId: string };
    const { userId, messageId } = req.body as { userId: string; messageId: string };
    const result = await this.lastSeen.updateLastSeen({ chatId, userId, messageId });
    sendSuccess(res, result, 200);
  };

  listUserChats = async (req: Request, res: Response): Promise<void> => {
    const { userId } = req.params as { userId: string };
    const chats = await this.chats.listUserChats(userId);
    sendSuccess(res, chats, 200);
  };
}

export const chatController = new ChatController();
