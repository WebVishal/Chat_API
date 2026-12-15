/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const { Pool } = require('pg');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const NAMESPACE = process.env.LOAD_TEST_NAMESPACE || 'lt300';
const BASE_URL = (process.env.BASE_URL || 'http://localhost:5000').replace(/\/+$/, '');
const TOTAL_USERS = 300;
const CENTRAL_USER_COUNT = 3;
const CONCURRENCY = Math.max(1, Math.min(20, Number(process.env.SETUP_CONCURRENCY || 5)));

if (process.env.NODE_ENV === 'production' && process.env.ALLOW_LOAD_TEST_IN_PROD !== 'true') {
  console.error('Refusing to run load-test setup in production. Set ALLOW_LOAD_TEST_IN_PROD=true to override.');
  process.exit(1);
}

function createPgPool() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required in .env');
  }
  const useSsl =
    !databaseUrl.includes('sslmode=disable') &&
    (databaseUrl.includes('sslmode=require') ||
      databaseUrl.includes('sslmode=verify-full') ||
      databaseUrl.includes('neon.tech'));

  return new Pool({
    connectionString: databaseUrl,
    ssl: useSsl ? { rejectUnauthorized: true } : undefined,
    max: 5,
  });
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => next());
  await Promise.all(workers);
  return results;
}

async function createOrGetChatViaApi(userAId, userBId, attempt = 1) {
  try {
    const res = await fetch(`${BASE_URL}/chat/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userAId, userBId }),
      signal: AbortSignal.timeout(30000),
    });

    const body = await res.json();
    if (!res.ok || !body.success) {
      throw new Error(
        `POST /chat/create failed (${res.status}): ${body?.error?.message || JSON.stringify(body)}`,
      );
    }

    return body.data;
  } catch (error) {
    if (attempt < 3) {
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
      return createOrGetChatViaApi(userAId, userBId, attempt + 1);
    }
    throw error;
  }
}

async function main() {
  console.log(`[setup] Starting idempotent 300-user setup (namespace=${NAMESPACE}, baseUrl=${BASE_URL})`);

  // Verify backend is reachable before mutating anything
  const healthRes = await fetch(`${BASE_URL}/health`, { signal: AbortSignal.timeout(5000) });
  if (!healthRes.ok) {
    throw new Error(`Backend health check failed at ${BASE_URL}/health (HTTP ${healthRes.status})`);
  }

  const pool = createPgPool();

  try {
    // 1. Upsert all 300 unique test users in a single transaction
    const client = await pool.connect();
    let users;
    try {
      await client.query('BEGIN');
      const names = [];
      const emails = [];
      const roles = [];
      const indices = [];

      for (let i = 1; i <= TOTAL_USERS; i += 1) {
        const isCentral = i <= CENTRAL_USER_COUNT;
        const role = isCentral ? 'central' : 'regular';
        const name = isCentral ? `Central User ${i} (${NAMESPACE})` : `Regular User ${i} (${NAMESPACE})`;
        const email = `${role}-${i}.${NAMESPACE}@loadtest.chatapi.local`;
        names.push(name);
        emails.push(email);
        roles.push(role);
        indices.push(i);
      }

      const upsertResult = await client.query(
        `
          INSERT INTO users (name, email)
          SELECT * FROM UNNEST($1::varchar[], $2::varchar[])
          ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name, updated_at = NOW()
          RETURNING id, name, email
        `,
        [names, emails],
      );

      await client.query('COMMIT');

      const byEmail = new Map(upsertResult.rows.map((row) => [row.email, row]));
      users = indices.map((userNumber, idx) => {
        const row = byEmail.get(emails[idx]);
        if (!row) {
          throw new Error(`Failed to resolve upserted user ${emails[idx]}`);
        }
        return {
          index: userNumber,
          id: row.id,
          name: row.name,
          email: row.email,
          role: roles[idx],
          centralSlot: userNumber <= CENTRAL_USER_COUNT ? userNumber : null,
        };
      });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    const centralUsers = users.filter((u) => u.role === 'central');
    const regularUsers = users.filter((u) => u.role === 'regular');

    if (centralUsers.length !== 3 || regularUsers.length !== 297) {
      throw new Error(`Unexpected user split: ${centralUsers.length} central, ${regularUsers.length} regular`);
    }

    // 2. Build exact round-robin mapping: User 4 -> User 1, User 5 -> User 2, User 6 -> User 3, ...
    const pairAssignments = regularUsers.map((regUser) => {
      const centralIdx = (regUser.index - 4) % CENTRAL_USER_COUNT;
      const centralUser = centralUsers[centralIdx];
      return {
        regularUser: regUser,
        centralUser,
        centralSlot: centralUser.centralSlot,
      };
    });

    console.log(`[setup] Creating/resolving 297 direct chats via ${BASE_URL}/chat/create (concurrency=${CONCURRENCY})...`);

    let createdCount = 0;
    let existingCount = 0;

    const chats = await runWithConcurrency(pairAssignments, CONCURRENCY, async (pair) => {
      const result = await createOrGetChatViaApi(pair.regularUser.id, pair.centralUser.id);
      if (result.isNew) {
        createdCount += 1;
      } else {
        existingCount += 1;
      }
      return {
        chatId: result.chatId,
        type: 'direct',
        centralSlot: pair.centralSlot,
        centralUserId: pair.centralUser.id,
        centralUserIndex: pair.centralUser.index,
        regularUserId: pair.regularUser.id,
        regularUserIndex: pair.regularUser.index,
      };
    });

    // 3. Verify database invariants
    const chatIds = chats.map((c) => c.chatId);
    const verifyResult = await pool.query(
      `
        SELECT
          c.id AS chat_id,
          c.type,
          COUNT(cm.user_id)::int AS member_count
        FROM chats c
        INNER JOIN chat_members cm ON cm.chat_id = c.id
        WHERE c.id = ANY($1::uuid[])
        GROUP BY c.id, c.type
      `,
      [chatIds],
    );

    if (verifyResult.rows.length !== 297) {
      throw new Error(`Expected 297 chats in DB, found ${verifyResult.rows.length}`);
    }

    for (const row of verifyResult.rows) {
      if (row.type !== 'direct' || row.member_count !== 2) {
        throw new Error(`Invariant failed for chat ${row.chat_id}: type=${row.type}, members=${row.member_count}`);
      }
    }

    const perCentral = { 1: 0, 2: 0, 3: 0 };
    for (const chat of chats) {
      perCentral[chat.centralSlot] += 1;
    }

    if (perCentral[1] !== 99 || perCentral[2] !== 99 || perCentral[3] !== 99) {
      throw new Error(`Uneven central distribution: ${JSON.stringify(perCentral)}`);
    }

    // 4. Persist datasets for k6 and Node scripts
    const dataDir = path.resolve(__dirname, '../data');
    fs.mkdirSync(dataDir, { recursive: true });

    const usersPayload = {
      namespace: NAMESPACE,
      generatedAt: new Date().toISOString(),
      totalUsers: users.length,
      centralUsers,
      regularUsers,
    };

    const chatsPayload = {
      namespace: NAMESPACE,
      generatedAt: new Date().toISOString(),
      totalChats: chats.length,
      distribution: perCentral,
      chats,
    };

    fs.writeFileSync(path.join(dataDir, 'users.json'), JSON.stringify(usersPayload, null, 2));
    fs.writeFileSync(path.join(dataDir, 'chats.json'), JSON.stringify(chatsPayload, null, 2));

    console.log('[setup] Verification passed:');
    console.log(`  - Unique test users: ${users.length} (3 central, 297 regular)`);
    console.log(`  - Direct conversations: ${chats.length} (${createdCount} created, ${existingCount} reused)`);
    console.log(`  - Central distribution: User1=${perCentral[1]}, User2=${perCentral[2]}, User3=${perCentral[3]}`);
    console.log(`  - Saved load-tests/data/users.json and load-tests/data/chats.json`);
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error('[setup] Failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
