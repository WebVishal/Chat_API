/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const { Pool } = require('pg');
const { cert, getApps, initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const NAMESPACE = process.env.LOAD_TEST_NAMESPACE || 'lt300';
const EMAIL_PATTERN = `%.${NAMESPACE}@loadtest.chatapi.local`;

if (process.env.NODE_ENV === 'production' && process.env.ALLOW_LOAD_TEST_IN_PROD !== 'true') {
  console.error('Refusing to run load-test cleanup in production.');
  process.exit(1);
}

function normalizePrivateKey(rawKey) {
  let normalized = (rawKey || '').trim();
  if (normalized.endsWith(',')) {
    normalized = normalized.slice(0, -1).trim();
  }
  if (
    (normalized.startsWith('"') && normalized.endsWith('"')) ||
    (normalized.startsWith("'") && normalized.endsWith("'"))
  ) {
    normalized = normalized.slice(1, -1);
  }
  return normalized.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\r\n/g, '\n').trim();
}

function initFirestore() {
  if (getApps().length === 0) {
    initializeApp({
      credential: cert({
        projectId: process.env.FIREBASE_PROJECT_ID,
        clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
        privateKey: normalizePrivateKey(process.env.FIREBASE_PRIVATE_KEY),
      }),
    });
  }
  return getFirestore();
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

async function main() {
  console.log(`[cleanup] Cleaning ONLY load-test data matching ${EMAIL_PATTERN}`);

  const pool = createPgPool();
  const db = initFirestore();

  try {
    // 1. Identify strictly test users and chats owned exclusively by test users
    const usersRes = await pool.query(
      'SELECT id, email FROM users WHERE email LIKE $1',
      [EMAIL_PATTERN],
    );
    const testUserIds = usersRes.rows.map((r) => r.id);

    if (testUserIds.length === 0) {
      console.log('[cleanup] No load-test users found. Nothing to delete.');
      return;
    }

    const chatsRes = await pool.query(
      `
        SELECT c.id
        FROM chats c
        WHERE EXISTS (
          SELECT 1 FROM chat_members cm
          WHERE cm.chat_id = c.id AND cm.user_id = ANY($1::uuid[])
        )
        AND NOT EXISTS (
          SELECT 1 FROM chat_members cm
          WHERE cm.chat_id = c.id AND NOT (cm.user_id = ANY($1::uuid[]))
        )
      `,
      [testUserIds],
    );
    const testChatIds = chatsRes.rows.map((r) => r.id);

    console.log(`[cleanup] Found ${testUserIds.length} test users and ${testChatIds.length} exclusive test chats.`);

    // 2. Recursively delete Firestore documents for those test chats only
    let deletedFirestoreChats = 0;
    const batchSize = 10;
    for (let i = 0; i < testChatIds.length; i += batchSize) {
      const slice = testChatIds.slice(i, i + batchSize);
      await Promise.all(
        slice.map(async (chatId) => {
          const chatRef = db.collection('chats').doc(chatId);
          await db.recursiveDelete(chatRef);
          deletedFirestoreChats += 1;
        }),
      );
    }

    // 3. Delete test chats (cascades chat_members) and test users in PostgreSQL
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (testChatIds.length > 0) {
        await client.query('DELETE FROM chats WHERE id = ANY($1::uuid[])', [testChatIds]);
      }
      const deletedUsers = await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [
        testUserIds,
      ]);
      await client.query('COMMIT');
      console.log(`[cleanup] Deleted ${deletedFirestoreChats} Firestore chat trees.`);
      console.log(`[cleanup] Deleted ${testChatIds.length} PostgreSQL chats and ${deletedUsers.rowCount} test users.`);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    // 4. Clean local generated JSON datasets
    const dataDir = path.resolve(__dirname, '../data');
    for (const file of ['users.json', 'chats.json']) {
      const fullPath = path.join(dataDir, file);
      if (fs.existsSync(fullPath)) {
        fs.unlinkSync(fullPath);
      }
    }

    console.log('[cleanup] Safe cleanup complete. Non-test production/dev records were untouched.');
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error('[cleanup] Failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
