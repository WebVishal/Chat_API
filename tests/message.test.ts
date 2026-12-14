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

describe('Message APIs (Send & Get Paginated Messages)', () => {
  const mockDb = new InMemoryFirestore();

  beforeEach(() => {
    mockDb.reset();
    jest.spyOn(firebaseConfig, 'getFirestoreDb').mockReturnValue(mockDb.asFirestore());
    jest.spyOn(chatRepository, 'touchUpdatedAt').mockResolvedValue();
    jest.spyOn(chatRepository, 'getMembershipStatus').mockImplementation(async (chatId, userId) => {
      if (chatId !== CHAT_ID) {
        return { chatExists: false, isMember: false };
      }
      return {
        chatExists: true,
        isMember: userId === USER_A || userId === USER_B,
      };
    });
  });

  it('sends a valid message and stores it in Firestore', async () => {
    const response = await request(app)
      .post(`/chat/${CHAT_ID}/message/send`)
      .send({ senderId: USER_A, text: '  Hello Bob!  ' });

    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      success: true,
      data: {
        messageId: expect.any(String),
        chatId: CHAT_ID,
        senderId: USER_A,
        text: 'Hello Bob!',
      },
    });

    const stored = mockDb.getDocument(`chats/${CHAT_ID}/messages/${response.body.data.messageId}`);
    expect(stored).toBeDefined();
    expect(stored?.senderId).toBe(USER_A);
    expect(stored?.text).toBe('Hello Bob!');
    expect(stored?.createdAt).toBeInstanceOf(Timestamp);
    expect(stored?.updatedAt).toBeNull();
    expect(stored?.deletedAt).toBeNull();
  });

  it('rejects empty and whitespace-only messages', async () => {
    const emptyRes = await request(app)
      .post(`/chat/${CHAT_ID}/message/send`)
      .send({ senderId: USER_A, text: '' });

    const whitespaceRes = await request(app)
      .post(`/chat/${CHAT_ID}/message/send`)
      .send({ senderId: USER_A, text: '   \n\t  ' });

    expect(emptyRes.status).toBe(400);
    expect(emptyRes.body.error.code).toBe('VALIDATION_ERROR');
    expect(whitespaceRes.status).toBe(400);
    expect(whitespaceRes.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects messages from non-members with 403 and missing chats with 404', async () => {
    const forbiddenRes = await request(app)
      .post(`/chat/${CHAT_ID}/message/send`)
      .send({ senderId: OUTSIDER, text: 'Can I join?' });

    const notFoundRes = await request(app)
      .post(`/chat/${MISSING_CHAT_ID}/message/send`)
      .send({ senderId: USER_A, text: 'Hello?' });

    expect(forbiddenRes.status).toBe(403);
    expect(forbiddenRes.body.error.code).toBe('FORBIDDEN');
    expect(notFoundRes.status).toBe(404);
    expect(notFoundRes.body.error.code).toBe('NOT_FOUND');
  });

  it('retrieves messages ordered by createdAt ascending with deterministic tie-breaking and pagination', async () => {
    const t1 = Timestamp.fromMillis(Date.parse('2026-01-01T10:00:00.000Z'));
    const t2 = Timestamp.fromMillis(Date.parse('2026-01-01T10:01:00.000Z'));
    const t3 = Timestamp.fromMillis(Date.parse('2026-01-01T10:02:00.000Z'));

    // Two messages share the exact same timestamp t2 to verify deterministic secondary ordering.
    mockDb.seedDocument(`chats/${CHAT_ID}/messages/msg_1`, {
      senderId: USER_A,
      text: 'First',
      createdAt: t1,
      updatedAt: null,
      deletedAt: null,
    });
    mockDb.seedDocument(`chats/${CHAT_ID}/messages/msg_2a`, {
      senderId: USER_B,
      text: 'Second A',
      createdAt: t2,
      updatedAt: null,
      deletedAt: null,
    });
    mockDb.seedDocument(`chats/${CHAT_ID}/messages/msg_2b`, {
      senderId: USER_A,
      text: 'Second B',
      createdAt: t2,
      updatedAt: null,
      deletedAt: null,
    });
    mockDb.seedDocument(`chats/${CHAT_ID}/messages/msg_3`, {
      senderId: USER_B,
      text: 'Third',
      createdAt: t3,
      updatedAt: null,
      deletedAt: null,
    });

    const page1 = await request(app)
      .get(`/chat/${CHAT_ID}/messages`)
      .query({ userId: USER_A, limit: 2 });

    expect(page1.status).toBe(200);
    expect(page1.body.data.messages.map((m: { messageId: string }) => m.messageId)).toEqual([
      'msg_2b',
      'msg_3',
    ]);
    expect(page1.body.data.pagination).toEqual({
      limit: 2,
      count: 2,
      hasMore: true,
      nextCursor: 'msg_2b',
    });

    const page2 = await request(app)
      .get(`/chat/${CHAT_ID}/messages`)
      .query({ userId: USER_A, limit: 2, beforeMessageId: page1.body.data.pagination.nextCursor });

    expect(page2.status).toBe(200);
    expect(page2.body.data.messages.map((m: { messageId: string }) => m.messageId)).toEqual([
      'msg_1',
      'msg_2a',
    ]);
    expect(page2.body.data.pagination).toEqual({
      limit: 2,
      count: 2,
      hasMore: false,
      nextCursor: null,
    });
  });

  it('rejects non-member message retrieval and invalid cursor message IDs', async () => {
    const forbiddenRes = await request(app)
      .get(`/chat/${CHAT_ID}/messages`)
      .query({ userId: OUTSIDER, limit: 10 });

    const missingCursorRes = await request(app)
      .get(`/chat/${CHAT_ID}/messages`)
      .query({ userId: USER_A, beforeMessageId: 'nonexistent_msg' });

    expect(forbiddenRes.status).toBe(403);
    expect(missingCursorRes.status).toBe(404);
  });

  it('returns 503 when Firestore fails during message send', async () => {
    mockDb.nextError = new Error('Firestore unavailable');

    const response = await request(app)
      .post(`/chat/${CHAT_ID}/message/send`)
      .send({ senderId: USER_A, text: 'Hello' });

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('FIRESTORE_ERROR');
  });
});
