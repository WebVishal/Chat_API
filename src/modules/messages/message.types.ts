import { Timestamp } from 'firebase-admin/firestore';

export interface FirestoreMessageDocument {
  senderId: string;
  text: string;
  createdAt: Timestamp;
  updatedAt: Timestamp | null;
  deletedAt: Timestamp | null;
}

export interface SendMessageInput {
  chatId: string;
  senderId: string;
  text: string;
}

export interface SendMessageResult {
  messageId: string;
  chatId: string;
  senderId: string;
  text: string;
}

export interface MessageDto {
  messageId: string;
  chatId: string;
  senderId: string;
  text: string;
  createdAt: string | null;
  updatedAt: string | null;
  deletedAt: string | null;
}

export interface GetMessagesInput {
  chatId: string;
  userId: string;
  limit: number;
  beforeMessageId?: string;
}

export interface GetMessagesResult {
  messages: MessageDto[];
  pagination: {
    limit: number;
    count: number;
    hasMore: boolean;
    nextCursor: string | null;
  };
}
