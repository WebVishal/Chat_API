import { Timestamp } from 'firebase-admin/firestore';
import request from 'supertest';
import * as firebaseConfig from '../src/config/firebase';
import { app } from '../src/app';
import { chatRepository } from '../src/modules/chats/chat.repository';
import { InMemoryFirestore } from './helpers/mockFirestore';

const CHAT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MISSING_CHAT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const OUTSIDER = '44444444-4444-4444-8444-444444444444';

describe('Read Receipts & Last Seen APIs', () => {
  const mockDb = new InMemoryFirestore();

  beforeEach(() => {
    mockDb.reset();
    jest.spyOn(firebaseConfig, 'getFirestoreDb').mockReturnValue(mockDb.asFirestore());
    jest.spyOn(chatRepository, 'getMembershipStatus').mockImplementation(async (chatId, userId) => {
      if (chatId !== CHAT_ID) {
        return { chatExists: false, isMember: false };
      }
      return {
        chatExists: true,
        isMember: userId === USER_A || userId === USER_B,
      };
    });

    mockDb.seedDocument(`chats/${CHAT_ID}/messages/msg_1`, {
      senderId: USER_A,
      text: 'First message',
      createdAt: Timestamp.fromMillis(Date.parse('2026-01-01T10:00:00.000Z')),
      updatedAt: null,
      deletedAt: null,
    });

    mockDb.seedDocument(`chats/${CHAT_ID}/messages/msg_2`, {
      senderId: USER_A,
      text: 'Second message',
      createdAt: Timestamp.fromMillis(Date.parse('2026-01-01T10:05:00.000Z')),
      updatedAt: null,
      deletedAt: null,
    });
  });

  describe('POST /chat/:chatId/message/:messageId/read', () => {
    it('marks another member message as read and is idempotent on repeated calls', async () => {
      const first = await request(app)
        .post(`/chat/${CHAT_ID}/message/msg_1/read`)
        .send({ userId: USER_B });

      expect(first.status).toBe(200);
      expect(first.body).toEqual({
        success: true,
        data: {
          messageId: 'msg_1',
          userId: USER_B,
          readAt: expect.any(String),
        },
      });

      const second = await request(app)
        .post(`/chat/${CHAT_ID}/message/msg_1/read`)
        .send({ userId: USER_B });

      expect(second.status).toBe(200);
      expect(second.body.data.readAt).toBe(first.body.data.readAt);
    });

    it('prevents users from marking their own messages as read', async () => {
      const response = await request(app)
        .post(`/chat/${CHAT_ID}/message/msg_1/read`)
        .send({ userId: USER_A });

      expect(response.status).toBe(400);
      expect(response.body.error.message).toMatch(/own messages/i);
    });

    it('returns 404 for missing messages or missing chats and 403 for non-members', async () => {
      const missingMsg = await request(app)
        .post(`/chat/${CHAT_ID}/message/does_not_exist/read`)
        .send({ userId: USER_B });

      const missingChat = await request(app)
        .post(`/chat/${MISSING_CHAT_ID}/message/msg_1/read`)
        .send({ userId: USER_B });

      const nonMember = await request(app)
        .post(`/chat/${CHAT_ID}/message/msg_1/read`)
        .send({ userId: OUTSIDER });

      expect(missingMsg.status).toBe(404);
      expect(missingChat.status).toBe(404);
      expect(nonMember.status).toBe(403);
    });

    it('returns 503 on Firestore failure', async () => {
      mockDb.nextError = new Error('Firestore timeout');

      const response = await request(app)
        .post(`/chat/${CHAT_ID}/message/msg_1/read`)
        .send({ userId: USER_B });

      expect(response.status).toBe(503);
      expect(response.body.error.code).toBe('FIRESTORE_ERROR');
    });
  });

  describe('POST /chat/:chatId/lastseen', () => {
    it('updates last seen forward and prevents moving backwards to an older message', async () => {
      const initial = await request(app)
        .post(`/chat/${CHAT_ID}/lastseen`)
        .send({ userId: USER_B, messageId: 'msg_1' });

      expect(initial.status).toBe(200);
      expect(initial.body).toEqual({
        success: true,
        data: {
          userId: USER_B,
          lastSeenMessageId: 'msg_1',
          lastSeenAt: expect.any(String),
        },
      });

      const forward = await request(app)
        .post(`/chat/${CHAT_ID}/lastseen`)
        .send({ userId: USER_B, messageId: 'msg_2' });

      expect(forward.status).toBe(200);
      expect(forward.body.data.lastSeenMessageId).toBe('msg_2');

      const backwards = await request(app)
        .post(`/chat/${CHAT_ID}/lastseen`)
        .send({ userId: USER_B, messageId: 'msg_1' });

      expect(backwards.status).toBe(400);
      expect(backwards.body.error.message).toMatch(/backwards/i);
    });

    it('treats setting the same lastSeen message as idempotent', async () => {
      const first = await request(app)
        .post(`/chat/${CHAT_ID}/lastseen`)
        .send({ userId: USER_B, messageId: 'msg_2' });

      const repeat = await request(app)
        .post(`/chat/${CHAT_ID}/lastseen`)
        .send({ userId: USER_B, messageId: 'msg_2' });

      expect(repeat.status).toBe(200);
      expect(repeat.body.data.lastSeenAt).toBe(first.body.data.lastSeenAt);
    });

    it('rejects missing messages and non-member users', async () => {
      const missingMsg = await request(app)
        .post(`/chat/${CHAT_ID}/lastseen`)
        .send({ userId: USER_B, messageId: 'unknown_msg' });

      const nonMember = await request(app)
        .post(`/chat/${CHAT_ID}/lastseen`)
        .send({ userId: OUTSIDER, messageId: 'msg_1' });

      expect(missingMsg.status).toBe(404);
      expect(nonMember.status).toBe(403);
    });
  });
});
