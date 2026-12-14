import { query, withTransaction } from '../../config/database';
import { ApiError } from '../../utils/ApiError';
import { UserRepository, userRepository as defaultUserRepository } from '../users/user.repository';
import {
  ChatMembershipStatus,
  ChatRecord,
  ChatType,
  CreateDirectChatResult,
  UserChatSummary,
} from './chat.types';

interface ChatRow {
  id: string;
  type: ChatType;
  created_at: Date;
  updated_at: Date;
}

interface UserChatRow {
  chat_id: string;
  type: ChatType;
  member_ids: string[];
  created_at: Date;
  updated_at: Date;
}

interface MembershipRow {
  chat_exists: boolean;
  is_member: boolean;
}

export function buildDirectChatKey(userAId: string, userBId: string): string {
  const [first, second] = [userAId.toLowerCase(), userBId.toLowerCase()].sort();
  return `${first}:${second}`;
}

export class ChatRepository {
  constructor(private readonly users: UserRepository = defaultUserRepository) {}

  async findOrCreateDirectChat(userAId: string, userBId: string): Promise<CreateDirectChatResult> {
    const directKey = buildDirectChatKey(userAId, userBId);

    return withTransaction(async (client) => {
      const existingUsers = await this.users.findByIds([userAId, userBId], client);
      if (existingUsers.length < 2) {
        const foundIds = new Set(existingUsers.map((user) => user.id.toLowerCase()));
        const missingIds = [userAId, userBId].filter((id) => !foundIds.has(id.toLowerCase()));
        throw ApiError.notFound(`User(s) not found: ${missingIds.join(', ')}`);
      }

      const inserted = await client.query<{ id: string }>(
        `
          INSERT INTO chats (type, direct_key)
          VALUES ('direct', $1)
          ON CONFLICT (direct_key) WHERE type = 'direct' DO NOTHING
          RETURNING id
        `,
        [directKey],
      );

      const newChat = inserted.rows[0];
      if (newChat) {
        await client.query(
          `
            INSERT INTO chat_members (chat_id, user_id)
            VALUES ($1, $2), ($1, $3)
            ON CONFLICT (chat_id, user_id) DO NOTHING
          `,
          [newChat.id, userAId, userBId],
        );

        return {
          chatId: newChat.id,
          isNew: true,
        };
      }

      const existing = await client.query<{ id: string }>(
        `
          SELECT id
          FROM chats
          WHERE direct_key = $1 AND type = 'direct'
        `,
        [directKey],
      );

      const existingChat = existing.rows[0];
      if (!existingChat) {
        throw ApiError.internal('Failed to resolve direct chat after conflict');
      }

      return {
        chatId: existingChat.id,
        isNew: false,
      };
    });
  }

  async findById(chatId: string): Promise<ChatRecord | null> {
    const result = await query<ChatRow>(
      `
        SELECT id, type, created_at, updated_at
        FROM chats
        WHERE id = $1
      `,
      [chatId],
    );

    const row = result.rows[0];
    if (!row) {
      return null;
    }

    return {
      id: row.id,
      type: row.type,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async getMembershipStatus(chatId: string, userId: string): Promise<ChatMembershipStatus> {
    const result = await query<MembershipRow>(
      `
        SELECT
          EXISTS(SELECT 1 FROM chats WHERE id = $1) AS chat_exists,
          EXISTS(
            SELECT 1 FROM chat_members WHERE chat_id = $1 AND user_id = $2
          ) AS is_member
      `,
      [chatId, userId],
    );

    const row = result.rows[0];
    return {
      chatExists: row?.chat_exists === true,
      isMember: row?.is_member === true,
    };
  }

  async touchUpdatedAt(chatId: string): Promise<void> {
    await query('UPDATE chats SET updated_at = NOW() WHERE id = $1', [chatId]);
  }

  async findUserChats(userId: string): Promise<UserChatSummary[]> {
    const result = await query<UserChatRow>(
      `
        SELECT
          c.id AS chat_id,
          c.type,
          c.created_at,
          c.updated_at,
          COALESCE(
            ARRAY_AGG(cm_all.user_id ORDER BY cm_all.joined_at ASC, cm_all.user_id ASC),
            ARRAY[]::uuid[]
          ) AS member_ids
        FROM chats c
        INNER JOIN chat_members cm_user
          ON cm_user.chat_id = c.id AND cm_user.user_id = $1
        INNER JOIN chat_members cm_all
          ON cm_all.chat_id = c.id
        GROUP BY c.id, c.type, c.created_at, c.updated_at
        ORDER BY c.updated_at DESC, c.id ASC
      `,
      [userId],
    );

    return result.rows.map((row) => ({
      chatId: row.chat_id,
      type: row.type,
      memberIds: row.member_ids,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
    }));
  }
}

export const chatRepository = new ChatRepository();
