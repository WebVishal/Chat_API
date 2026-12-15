import { FieldPath, FieldValue, Firestore } from 'firebase-admin/firestore';
import { getFirestoreDb } from '../../config/firebase';
import { ApiError } from '../../utils/ApiError';
import { timestampToIso } from '../../utils/firestore';
import { logger } from '../../utils/logger';
import { recordFirestoreOp } from '../../utils/metrics';
import { chatRepository, ChatRepository } from '../chats/chat.repository';
import { chatService, ChatService } from '../chats/chat.service';
import {
  FirestoreMessageDocument,
  GetMessagesInput,
  GetMessagesResult,
  MessageDto,
  SendMessageInput,
  SendMessageResult,
} from './message.types';

export class MessageService {
  constructor(
    private readonly chats: ChatService = chatService,
    private readonly chatRepo: ChatRepository = chatRepository,
    private readonly getDb: () => Firestore = () => getFirestoreDb(),
  ) {}

  async sendMessage(input: SendMessageInput): Promise<SendMessageResult> {
    await this.chats.assertChatMembership(input.chatId, input.senderId);

    const db = this.getDb();
    const messagesCollection = db.collection('chats').doc(input.chatId).collection('messages');
    const docRef = messagesCollection.doc();

    const fsStart = process.hrtime.bigint();
    try {
      await docRef.set({
        senderId: input.senderId,
        text: input.text,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: null,
        deletedAt: null,
      });
      recordFirestoreOp('write', Number(process.hrtime.bigint() - fsStart) / 1e6, false);
    } catch (error) {
      recordFirestoreOp('write', Number(process.hrtime.bigint() - fsStart) / 1e6, true);
      logger.error('Failed to persist message in Firestore', {
        chatId: input.chatId,
        senderId: input.senderId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw ApiError.firestore('Failed to send message');
    }

    // Best-effort metadata sync: PostgreSQL and Firestore do not share a distributed transaction.
    try {
      await this.chatRepo.touchUpdatedAt(input.chatId);
    } catch (error) {
      logger.warn(
        'Message stored in Firestore, but failed to update chat timestamp in PostgreSQL',
        {
          chatId: input.chatId,
          messageId: docRef.id,
          error: error instanceof Error ? error.message : String(error),
        },
      );
    }

    return {
      messageId: docRef.id,
      chatId: input.chatId,
      senderId: input.senderId,
      text: input.text,
    };
  }

  async getMessages(input: GetMessagesInput): Promise<GetMessagesResult> {
    await this.chats.assertChatMembership(input.chatId, input.userId);

    const db = this.getDb();
    const messagesCollection = db.collection('chats').doc(input.chatId).collection('messages');

    const fsStart = process.hrtime.bigint();
    try {
      let messagesQuery = messagesCollection
        .orderBy('createdAt', 'desc')
        .orderBy(FieldPath.documentId(), 'desc');

      if (input.beforeMessageId) {
        const cursorSnap = await messagesCollection.doc(input.beforeMessageId).get();
        if (!cursorSnap.exists) {
          throw ApiError.notFound('Cursor message not found in this chat');
        }
        messagesQuery = messagesQuery.startAfter(cursorSnap);
      }

      const snapshot = await messagesQuery.limit(input.limit + 1).get();
      recordFirestoreOp('read', Number(process.hrtime.bigint() - fsStart) / 1e6, false);
      const hasMore = snapshot.docs.length > input.limit;
      const pageDocs = hasMore ? snapshot.docs.slice(0, input.limit) : snapshot.docs;

      // Reverse the bounded page so callers receive chronological (createdAt ASC, id ASC) order.
      const orderedDocs = [...pageDocs].reverse();

      const messages: MessageDto[] = orderedDocs.map((doc) => {
        const data = doc.data() as FirestoreMessageDocument;
        return {
          messageId: doc.id,
          chatId: input.chatId,
          senderId: data.senderId,
          text: data.text,
          createdAt: timestampToIso(data.createdAt),
          updatedAt: timestampToIso(data.updatedAt),
          deletedAt: timestampToIso(data.deletedAt),
        };
      });

      const nextCursor = hasMore && messages[0] ? messages[0].messageId : null;

      return {
        messages,
        pagination: {
          limit: input.limit,
          count: messages.length,
          hasMore,
          nextCursor,
        },
      };
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }

      recordFirestoreOp('read', Number(process.hrtime.bigint() - fsStart) / 1e6, true);
      logger.error('Failed to fetch messages from Firestore', {
        chatId: input.chatId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw ApiError.firestore('Failed to fetch messages');
    }
  }
}

export const messageService = new MessageService();
