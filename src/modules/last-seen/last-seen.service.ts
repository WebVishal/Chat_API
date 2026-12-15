import { FieldValue, Firestore, Timestamp } from 'firebase-admin/firestore';
import { getFirestoreDb } from '../../config/firebase';
import { ApiError } from '../../utils/ApiError';
import { compareMessagePosition, timestampToIso } from '../../utils/firestore';
import { logger } from '../../utils/logger';
import { recordFirestoreOp } from '../../utils/metrics';
import { chatService, ChatService } from '../chats/chat.service';
import { FirestoreMessageDocument } from '../messages/message.types';

export interface UpdateLastSeenInput {
  chatId: string;
  userId: string;
  messageId: string;
}

export interface LastSeenResult {
  userId: string;
  lastSeenMessageId: string;
  lastSeenAt: string;
}

interface FirestoreLastSeenDocument {
  userId: string;
  lastSeenMessageId: string;
  lastSeenMessageCreatedAt?: Timestamp;
  lastSeenAt: Timestamp;
}

export class LastSeenService {
  constructor(
    private readonly chats: ChatService = chatService,
    private readonly getDb: () => Firestore = () => getFirestoreDb(),
  ) {}

  async updateLastSeen(input: UpdateLastSeenInput): Promise<LastSeenResult> {
    await this.chats.assertChatMembership(input.chatId, input.userId);

    const db = this.getDb();
    const chatRef = db.collection('chats').doc(input.chatId);
    const messagesCollection = chatRef.collection('messages');
    const targetMessageRef = messagesCollection.doc(input.messageId);
    const lastSeenRef = chatRef.collection('lastSeen').doc(input.userId);

    const fsStart = process.hrtime.bigint();
    try {
      const unchangedLastSeenAt = await db.runTransaction<string | null>(async (transaction) => {
        const targetMessageSnap = await transaction.get(targetMessageRef);
        if (!targetMessageSnap.exists) {
          throw ApiError.notFound('Message not found in this chat');
        }

        const targetMessage = targetMessageSnap.data() as FirestoreMessageDocument;
        const targetCreatedAt = targetMessage.createdAt;
        if (!targetCreatedAt) {
          throw ApiError.internal('Message timestamp is not yet available');
        }

        const currentLastSeenSnap = await transaction.get(lastSeenRef);
        if (currentLastSeenSnap.exists) {
          const currentData = currentLastSeenSnap.data() as FirestoreLastSeenDocument;

          if (currentData.lastSeenMessageId === input.messageId) {
            return timestampToIso(currentData.lastSeenAt) ?? new Date().toISOString();
          }

          let currentCreatedAt = currentData.lastSeenMessageCreatedAt;
          if (!currentCreatedAt) {
            const previousMessageSnap = await transaction.get(
              messagesCollection.doc(currentData.lastSeenMessageId),
            );
            if (previousMessageSnap.exists) {
              const previousMessage = previousMessageSnap.data() as FirestoreMessageDocument;
              currentCreatedAt = previousMessage.createdAt;
            }
          }

          if (currentCreatedAt) {
            const comparison = compareMessagePosition(
              targetCreatedAt,
              input.messageId,
              currentCreatedAt,
              currentData.lastSeenMessageId,
            );

            if (comparison < 0) {
              throw ApiError.badRequest(
                'Last seen pointer cannot move backwards to an older message',
              );
            }
          }
        }

        transaction.set(lastSeenRef, {
          userId: input.userId,
          lastSeenMessageId: input.messageId,
          lastSeenMessageCreatedAt: targetCreatedAt,
          lastSeenAt: FieldValue.serverTimestamp(),
        });

        return null;
      });

      if (unchangedLastSeenAt) {
        recordFirestoreOp('read', Number(process.hrtime.bigint() - fsStart) / 1e6, false);
        return {
          userId: input.userId,
          lastSeenMessageId: input.messageId,
          lastSeenAt: unchangedLastSeenAt,
        };
      }

      const persistedSnap = await lastSeenRef.get();
      recordFirestoreOp('write', Number(process.hrtime.bigint() - fsStart) / 1e6, false);
      const persistedData = persistedSnap.data() as FirestoreLastSeenDocument | undefined;
      const lastSeenAt = timestampToIso(persistedData?.lastSeenAt) ?? new Date().toISOString();

      return {
        userId: input.userId,
        lastSeenMessageId: input.messageId,
        lastSeenAt,
      };
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }

      recordFirestoreOp('write', Number(process.hrtime.bigint() - fsStart) / 1e6, true);
      logger.error('Failed to update last seen message in Firestore', {
        chatId: input.chatId,
        userId: input.userId,
        messageId: input.messageId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw ApiError.firestore('Failed to update last seen message');
    }
  }
}

export const lastSeenService = new LastSeenService();
