import { FieldValue, Firestore, Timestamp } from 'firebase-admin/firestore';
import { getFirestoreDb } from '../../config/firebase';
import { ApiError } from '../../utils/ApiError';
import { timestampToIso } from '../../utils/firestore';
import { logger } from '../../utils/logger';
import { recordFirestoreOp } from '../../utils/metrics';
import { chatService, ChatService } from '../chats/chat.service';
import { FirestoreMessageDocument } from '../messages/message.types';

export interface MarkMessageAsReadInput {
  chatId: string;
  messageId: string;
  userId: string;
}

export interface ReadReceiptResult {
  messageId: string;
  userId: string;
  readAt: string;
}

interface FirestoreReadReceiptDocument {
  userId: string;
  readAt: Timestamp;
}

export class ReadReceiptService {
  constructor(
    private readonly chats: ChatService = chatService,
    private readonly getDb: () => Firestore = () => getFirestoreDb(),
  ) {}

  async markMessageAsRead(input: MarkMessageAsReadInput): Promise<ReadReceiptResult> {
    await this.chats.assertChatMembership(input.chatId, input.userId);

    const db = this.getDb();
    const messageRef = db
      .collection('chats')
      .doc(input.chatId)
      .collection('messages')
      .doc(input.messageId);
    const receiptRef = messageRef.collection('readReceipts').doc(input.userId);

    const fsStart = process.hrtime.bigint();
    try {
      const existingReadAt = await db.runTransaction<string | null>(async (transaction) => {
        const messageSnap = await transaction.get(messageRef);
        if (!messageSnap.exists) {
          throw ApiError.notFound('Message not found in this chat');
        }

        const messageData = messageSnap.data() as FirestoreMessageDocument;
        if (messageData.senderId.toLowerCase() === input.userId.toLowerCase()) {
          throw ApiError.badRequest('Users cannot mark their own messages as read');
        }

        const existingReceiptSnap = await transaction.get(receiptRef);
        if (existingReceiptSnap.exists) {
          const existingData = existingReceiptSnap.data() as FirestoreReadReceiptDocument;
          return timestampToIso(existingData.readAt);
        }

        transaction.set(receiptRef, {
          userId: input.userId,
          readAt: FieldValue.serverTimestamp(),
        });

        return null;
      });

      if (existingReadAt) {
        recordFirestoreOp('read', Number(process.hrtime.bigint() - fsStart) / 1e6, false);
        return {
          messageId: input.messageId,
          userId: input.userId,
          readAt: existingReadAt,
        };
      }

      const persistedSnap = await receiptRef.get();
      recordFirestoreOp('write', Number(process.hrtime.bigint() - fsStart) / 1e6, false);
      const persistedData = persistedSnap.data() as FirestoreReadReceiptDocument | undefined;
      const readAt = timestampToIso(persistedData?.readAt) ?? new Date().toISOString();

      return {
        messageId: input.messageId,
        userId: input.userId,
        readAt,
      };
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }

      recordFirestoreOp('write', Number(process.hrtime.bigint() - fsStart) / 1e6, true);
      logger.error('Failed to mark message as read in Firestore', {
        chatId: input.chatId,
        messageId: input.messageId,
        userId: input.userId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw ApiError.firestore('Failed to record read receipt');
    }
  }
}

export const readReceiptService = new ReadReceiptService();
