import { ApiError } from '../../utils/ApiError';
import { UserRepository, userRepository as defaultUserRepository } from '../users/user.repository';
import { ChatRepository, chatRepository as defaultChatRepository } from './chat.repository';
import { CreateDirectChatInput, CreateDirectChatResult, UserChatSummary } from './chat.types';

export class ChatService {
  constructor(
    private readonly chats: ChatRepository = defaultChatRepository,
    private readonly users: UserRepository = defaultUserRepository,
  ) {}

  async createOrGetDirectChat(input: CreateDirectChatInput): Promise<CreateDirectChatResult> {
    if (input.userAId.toLowerCase() === input.userBId.toLowerCase()) {
      throw ApiError.badRequest('Cannot create a direct chat with the same user');
    }

    return this.chats.findOrCreateDirectChat(input.userAId, input.userBId);
  }

  async assertChatMembership(chatId: string, userId: string): Promise<void> {
    const status = await this.chats.getMembershipStatus(chatId, userId);

    if (!status.chatExists) {
      throw ApiError.notFound('Chat not found');
    }

    if (!status.isMember) {
      throw ApiError.forbidden('User is not a member of this chat');
    }
  }

  async listUserChats(userId: string): Promise<UserChatSummary[]> {
    const userExists = await this.users.existsById(userId);
    if (!userExists) {
      throw ApiError.notFound('User not found');
    }

    return this.chats.findUserChats(userId);
  }
}

export const chatService = new ChatService();
