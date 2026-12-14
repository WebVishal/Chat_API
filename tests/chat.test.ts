import crypto from 'crypto';
import request from 'supertest';
import { PoolClient, QueryResult, QueryResultRow } from 'pg';
import * as database from '../src/config/database';
import { validateEnv } from '../src/config/env';
import { app } from '../src/app';

interface FakeUser {
  id: string;
  name: string;
  email: string;
  created_at: Date;
  updated_at: Date;
}

interface FakeChat {
  id: string;
  type: 'direct' | 'group';
  direct_key: string | null;
  created_at: Date;
  updated_at: Date;
}

interface FakeChatMember {
  id: string;
  chat_id: string;
  user_id: string;
  joined_at: Date;
}

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const USER_C = '33333333-3333-4333-8333-333333333333';
const UNKNOWN_USER = '99999999-9999-4999-8999-999999999999';

function createFakePgStore() {
  const users = new Map<string, FakeUser>();
  const chats = new Map<string, FakeChat>();
  const directKeyIndex = new Map<string, string>();
  const chatMembers: FakeChatMember[] = [];

  function seedUser(id: string, name: string, email: string): void {
    const now = new Date('2026-01-01T00:00:00.000Z');
    users.set(id, { id, name, email, created_at: now, updated_at: now });
  }

  function makeResult<T extends QueryResultRow>(rows: T[]): QueryResult<T> {
    return {
      command: 'SELECT',
      oid: 0,
      fields: [],
      rows,
      rowCount: rows.length,
    };
  }

  async function executeSql(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<QueryResult<QueryResultRow>> {
    const normalized = sql.replace(/\s+/g, ' ').trim();

    if (
      normalized.startsWith(
        'SELECT id, name, email, created_at, updated_at FROM users WHERE id = ANY',
      )
    ) {
      const ids = (params[0] as string[]) ?? [];
      const rows = ids.map((id) => users.get(id)).filter((u): u is FakeUser => u !== undefined);
      return makeResult(rows);
    }

    if (normalized.startsWith('SELECT EXISTS(SELECT 1 FROM users WHERE id = $1)')) {
      const exists = users.has(params[0] as string);
      return makeResult([{ exists }]);
    }

    if (normalized.startsWith("INSERT INTO chats (type, direct_key) VALUES ('direct', $1)")) {
      const directKey = params[0] as string;
      if (directKeyIndex.has(directKey)) {
        return makeResult([]);
      }

      const id = crypto.randomUUID();
      const now = new Date();
      chats.set(id, {
        id,
        type: 'direct',
        direct_key: directKey,
        created_at: now,
        updated_at: now,
      });
      directKeyIndex.set(directKey, id);
      return makeResult([{ id }]);
    }

    if (normalized.startsWith('INSERT INTO chat_members (chat_id, user_id)')) {
      const chatId = params[0] as string;
      const memberIds = [params[1] as string, params[2] as string];
      for (const userId of memberIds) {
        const exists = chatMembers.some((m) => m.chat_id === chatId && m.user_id === userId);
        if (!exists) {
          chatMembers.push({
            id: crypto.randomUUID(),
            chat_id: chatId,
            user_id: userId,
            joined_at: new Date(),
          });
        }
      }
      return makeResult([]);
    }

    if (normalized.startsWith("SELECT id FROM chats WHERE direct_key = $1 AND type = 'direct'")) {
      const directKey = params[0] as string;
      const chatId = directKeyIndex.get(directKey);
      return makeResult(chatId ? [{ id: chatId }] : []);
    }

    if (normalized.includes('ARRAY_AGG(cm_all.user_id')) {
      const userId = params[0] as string;
      const userChatIds = new Set(
        chatMembers.filter((m) => m.user_id === userId).map((m) => m.chat_id),
      );

      const rows = Array.from(userChatIds)
        .map((chatId) => chats.get(chatId))
        .filter((chat): chat is FakeChat => chat !== undefined)
        .sort((a, b) => b.updated_at.getTime() - a.updated_at.getTime())
        .map((chat) => ({
          chat_id: chat.id,
          type: chat.type,
          created_at: chat.created_at,
          updated_at: chat.updated_at,
          member_ids: chatMembers.filter((m) => m.chat_id === chat.id).map((m) => m.user_id),
        }));

      return makeResult(rows);
    }

    throw new Error(`Unhandled SQL in test stub: ${normalized}`);
  }

  return {
    seedUser,
    chats,
    executeSql,
  };
}

describe('Chat APIs (Create/Get Direct Chat & List User Chats)', () => {
  let store: ReturnType<typeof createFakePgStore>;

  beforeEach(() => {
    store = createFakePgStore();
    store.seedUser(USER_A, 'Alice', 'alice@example.com');
    store.seedUser(USER_B, 'Bob', 'bob@example.com');
    store.seedUser(USER_C, 'Charlie', 'charlie@example.com');

    jest.spyOn(database, 'query').mockImplementation((sql, params) => {
      return store.executeSql(sql, params) as Promise<QueryResult<never>>;
    });

    jest.spyOn(database, 'withTransaction').mockImplementation(async (operation) => {
      const fakeClient = {
        query: (sql: string, params?: unknown[]) => store.executeSql(sql, params),
      } as unknown as PoolClient;
      return operation(fakeClient);
    });
  });

  it('creates a new direct chat between two existing users', async () => {
    const response = await request(app).post('/chat/create').send({
      userAId: USER_A,
      userBId: USER_B,
    });

    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      success: true,
      data: {
        chatId: expect.any(String),
        isNew: true,
      },
    });
  });

  it('returns the existing direct chat regardless of user ID order', async () => {
    const first = await request(app).post('/chat/create').send({
      userAId: USER_A,
      userBId: USER_B,
    });
    const second = await request(app).post('/chat/create').send({
      userAId: USER_B,
      userBId: USER_A,
    });

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.data.chatId).toBe(first.body.data.chatId);
    expect(second.body.data.isNew).toBe(false);
  });

  it('prevents creating a self-chat', async () => {
    const response = await request(app).post('/chat/create').send({
      userAId: USER_A,
      userBId: USER_A,
    });

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(response.body.error.message).toMatch(/same user/i);
  });

  it('rejects non-existing users', async () => {
    const response = await request(app).post('/chat/create').send({
      userAId: USER_A,
      userBId: UNKNOWN_USER,
    });

    expect(response.status).toBe(404);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('NOT_FOUND');
  });

  it('prevents duplicate direct chats under concurrent creation requests', async () => {
    const [res1, res2, res3] = await Promise.all([
      request(app).post('/chat/create').send({ userAId: USER_A, userBId: USER_B }),
      request(app).post('/chat/create').send({ userAId: USER_B, userBId: USER_A }),
      request(app).post('/chat/create').send({ userAId: USER_A, userBId: USER_B }),
    ]);

    const chatIds = new Set([res1.body.data.chatId, res2.body.data.chatId, res3.body.data.chatId]);
    const createdFlags = [res1.body.data.isNew, res2.body.data.isNew, res3.body.data.isNew];

    expect(chatIds.size).toBe(1);
    expect(createdFlags.filter(Boolean)).toHaveLength(1);
    expect(store.chats.size).toBe(1);
  });

  it('rejects invalid UUID payloads with 400 validation error', async () => {
    const response = await request(app).post('/chat/create').send({
      userAId: 'not-a-uuid',
      userBId: USER_B,
    });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('lists user chats ordered by latest updated_at first with member IDs', async () => {
    const chatAB = await request(app).post('/chat/create').send({
      userAId: USER_A,
      userBId: USER_B,
    });
    const chatAC = await request(app).post('/chat/create').send({
      userAId: USER_A,
      userBId: USER_C,
    });

    const olderChat = store.chats.get(chatAB.body.data.chatId);
    const newerChat = store.chats.get(chatAC.body.data.chatId);
    if (olderChat && newerChat) {
      olderChat.updated_at = new Date('2026-01-01T10:00:00.000Z');
      newerChat.updated_at = new Date('2026-01-01T12:00:00.000Z');
    }

    const response = await request(app).get(`/user/${USER_A}/chats`);

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data).toHaveLength(2);
    expect(response.body.data[0].chatId).toBe(chatAC.body.data.chatId);
    expect(response.body.data[0].type).toBe('direct');
    expect(response.body.data[0].memberIds).toEqual(expect.arrayContaining([USER_A, USER_C]));
    expect(response.body.data[1].chatId).toBe(chatAB.body.data.chatId);
  });

  it('returns 404 when listing chats for a non-existent user', async () => {
    const response = await request(app).get(`/user/${UNKNOWN_USER}/chats`);

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
  });

  it('returns 503 without leaking SQL details on database connection failure', async () => {
    const dbError = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), {
      code: 'ECONNREFUSED',
    });
    jest.spyOn(database, 'withTransaction').mockRejectedValueOnce(dbError);

    const response = await request(app).post('/chat/create').send({
      userAId: USER_A,
      userBId: USER_B,
    });

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('DATABASE_ERROR');
    expect(response.body.error.message).not.toContain('127.0.0.1');
  });

  it('returns 404 for unknown routes and 400 for malformed JSON', async () => {
    const notFoundRes = await request(app).get('/does-not-exist');
    expect(notFoundRes.status).toBe(404);

    const malformedRes = await request(app)
      .post('/chat/create')
      .set('Content-Type', 'application/json')
      .send('{"userAId":');
    expect(malformedRes.status).toBe(400);
    expect(malformedRes.body.error.code).toBe('INVALID_JSON');
  });

  it('normalizes escaped newlines in FIREBASE_PRIVATE_KEY during env validation', () => {
    const validated = validateEnv({
      NODE_ENV: 'production',
      PORT: '8080',
      DATABASE_URL: 'postgresql://user:pass@ep-test.neon.tech/db?sslmode=require',
      FIREBASE_PROJECT_ID: 'demo-project',
      FIREBASE_CLIENT_EMAIL: 'svc@demo-project.iam.gserviceaccount.com',
      FIREBASE_PRIVATE_KEY: '"-----BEGIN PRIVATE KEY-----\\nLINE1\\n-----END PRIVATE KEY-----\\n"',
      CORS_ORIGIN: 'https://chat.example.com',
    });

    expect(validated.PORT).toBe(8080);
    expect(validated.FIREBASE_PRIVATE_KEY).toContain('\nLINE1\n');
    expect(validated.FIREBASE_PRIVATE_KEY.startsWith('-----BEGIN PRIVATE KEY-----')).toBe(true);
  });
});
