/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const { Pool } = require('pg');
const { cert, getApps, initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const BASE_URL = (process.env.BASE_URL || 'http://localhost:5000').replace(/\/+$/, '');
const RUN_ID = process.env.TEST_RUN_ID || '';
const SAMPLE_API_ORDER_CHECKS = Number(process.env.CONSISTENCY_API_SAMPLE || 15);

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

  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: useSsl ? { rejectUnauthorized: true } : undefined,
    max: 5,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 15000,
  });
  pool.on('error', () => {});
  return pool;
}

function extractTag(text, key) {
  const match = typeof text === 'string' ? text.match(new RegExp(`\\[${key}:([^\\]]+)\\]`)) : null;
  return match ? match[1] : null;
}

async function main() {
  const chatsPath = path.resolve(__dirname, '../data/chats.json');
  const usersPath = path.resolve(__dirname, '../data/users.json');

  if (!fs.existsSync(chatsPath) || !fs.existsSync(usersPath)) {
    throw new Error('Test datasets missing. Run "npm run load:setup" first.');
  }

  const chatsData = JSON.parse(fs.readFileSync(chatsPath, 'utf-8'));
  const usersData = JSON.parse(fs.readFileSync(usersPath, 'utf-8'));

  const pool = createPgPool();
  const db = initFirestore();
  let poolClosed = false;

  const report = {
    checkedAt: new Date().toISOString(),
    runIdFilter: RUN_ID || 'all',
    namespace: chatsData.namespace,
    postgresql: {
      expectedUsers: 300,
      actualUsers: 0,
      expectedChats: 297,
      actualChats: 0,
      invalidChats: [],
      centralConversationCounts: { 1: 0, 2: 0, 3: 0 },
    },
    firestore: {
      chatsScanned: 0,
      messagesScanned: 0,
      messagesMatchingRunId: 0,
      readReceiptsScanned: 0,
      lastSeenDocsScanned: 0,
      invalidSenderMessages: [],
      duplicateClientMessageIds: [],
      invalidReadReceipts: [],
      selfReadReceipts: [],
      invalidLastSeenDocs: [],
      orderingViolations: [],
    },
    passed: true,
  };

  try {
    // 1. Validate PostgreSQL structure
    const allUserIds = [
      ...usersData.centralUsers.map((u) => u.id),
      ...usersData.regularUsers.map((u) => u.id),
    ];
    const userCountRes = await pool.query(
      'SELECT COUNT(*)::int AS cnt FROM users WHERE id = ANY($1::uuid[])',
      [allUserIds],
    );
    report.postgresql.actualUsers = userCountRes.rows[0].cnt;

    const chatIds = chatsData.chats.map((c) => c.chatId);
    const pgChatsRes = await pool.query(
      `
        SELECT c.id, c.type, ARRAY_AGG(cm.user_id) AS member_ids
        FROM chats c
        INNER JOIN chat_members cm ON cm.chat_id = c.id
        WHERE c.id = ANY($1::uuid[])
        GROUP BY c.id, c.type
      `,
      [chatIds],
    );

    report.postgresql.actualChats = pgChatsRes.rows.length;
    const pgMembersByChat = new Map();

    for (const row of pgChatsRes.rows) {
      pgMembersByChat.set(row.id, new Set(row.member_ids));
      if (row.type !== 'direct' || row.member_ids.length !== 2) {
        report.postgresql.invalidChats.push({
          chatId: row.id,
          type: row.type,
          memberCount: row.member_ids.length,
        });
      }
    }

    for (const chat of chatsData.chats) {
      if (pgMembersByChat.has(chat.chatId)) {
        report.postgresql.centralConversationCounts[chat.centralSlot] += 1;
      }
    }

    await pool.end();
    poolClosed = true;

    // 2. Validate Firestore messages, read receipts, and lastSeen across test chats
    const seenClientIds = new Set();
    const concurrency = 15;
    let cursor = 0;

    async function scanWorker() {
      while (cursor < chatsData.chats.length) {
        const chat = chatsData.chats[cursor++];
        const members = pgMembersByChat.get(chat.chatId) || new Set();
        const chatRef = db.collection('chats').doc(chat.chatId);

        const messagesSnap = await chatRef.collection('messages').get();
        report.firestore.chatsScanned += 1;

        const messageIdsInChat = new Set();
        for (const msgDoc of messagesSnap.docs) {
          messageIdsInChat.add(msgDoc.id);
          const data = msgDoc.data();
          report.firestore.messagesScanned += 1;

          const msgRunId = extractTag(data.text, 'run');
          if (!RUN_ID || msgRunId === RUN_ID) {
            report.firestore.messagesMatchingRunId += 1;
          }

          if (!members.has(data.senderId)) {
            report.firestore.invalidSenderMessages.push({
              chatId: chat.chatId,
              messageId: msgDoc.id,
              senderId: data.senderId,
            });
          }

          const clientMid = extractTag(data.text, 'mid');
          if (clientMid) {
            if (seenClientIds.has(clientMid)) {
              report.firestore.duplicateClientMessageIds.push({
                chatId: chat.chatId,
                messageId: msgDoc.id,
                clientMid,
              });
            } else {
              seenClientIds.add(clientMid);
            }
          }

          const receiptsSnap = await msgDoc.ref.collection('readReceipts').get();
          for (const receiptDoc of receiptsSnap.docs) {
            report.firestore.readReceiptsScanned += 1;
            const rData = receiptDoc.data();
            if (!members.has(rData.userId)) {
              report.firestore.invalidReadReceipts.push({
                chatId: chat.chatId,
                messageId: msgDoc.id,
                userId: rData.userId,
              });
            }
            if (rData.userId === data.senderId) {
              report.firestore.selfReadReceipts.push({
                chatId: chat.chatId,
                messageId: msgDoc.id,
                userId: rData.userId,
              });
            }
          }
        }

        const lastSeenSnap = await chatRef.collection('lastSeen').get();
        for (const lsDoc of lastSeenSnap.docs) {
          report.firestore.lastSeenDocsScanned += 1;
          const lsData = lsDoc.data();
          if (!members.has(lsData.userId) || !messageIdsInChat.has(lsData.lastSeenMessageId)) {
            report.firestore.invalidLastSeenDocs.push({
              chatId: chat.chatId,
              userId: lsData.userId,
              lastSeenMessageId: lsData.lastSeenMessageId,
            });
          }
        }
      }
    }

    await Promise.all(Array.from({ length: concurrency }, () => scanWorker()));

    // 3. Verify API chronological ordering on a sample of chats
    const sampleChats = chatsData.chats.slice(0, Math.min(SAMPLE_API_ORDER_CHECKS, chatsData.chats.length));
    for (const chat of sampleChats) {
      const res = await fetch(
        `${BASE_URL}/chat/${chat.chatId}/messages?userId=${chat.regularUserId}&limit=50`,
        { signal: AbortSignal.timeout(10000) },
      );
      if (!res.ok) {
        continue;
      }
      const payload = await res.json();
      const msgs = payload?.data?.messages || [];
      for (let i = 1; i < msgs.length; i += 1) {
        const prev = msgs[i - 1];
        const curr = msgs[i];
        if (prev.createdAt && curr.createdAt) {
          const prevTs = Date.parse(prev.createdAt);
          const currTs = Date.parse(curr.createdAt);
          if (currTs < prevTs || (currTs === prevTs && curr.messageId < prev.messageId)) {
            report.firestore.orderingViolations.push({
              chatId: chat.chatId,
              prevMessageId: prev.messageId,
              currMessageId: curr.messageId,
            });
          }
        }
      }
    }

    // Determine pass/fail
    const hasFailure =
      report.postgresql.actualUsers !== 300 ||
      report.postgresql.actualChats !== 297 ||
      report.postgresql.invalidChats.length > 0 ||
      report.postgresql.centralConversationCounts[1] !== 99 ||
      report.postgresql.centralConversationCounts[2] !== 99 ||
      report.postgresql.centralConversationCounts[3] !== 99 ||
      report.firestore.invalidSenderMessages.length > 0 ||
      report.firestore.duplicateClientMessageIds.length > 0 ||
      report.firestore.invalidReadReceipts.length > 0 ||
      report.firestore.selfReadReceipts.length > 0 ||
      report.firestore.invalidLastSeenDocs.length > 0 ||
      report.firestore.orderingViolations.length > 0;

    report.passed = !hasFailure;

    const reportsDir = path.resolve(__dirname, '../reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    const outPath = path.join(reportsDir, `consistency-${RUN_ID || Date.now()}.json`);
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));

    console.log(`[consistency] Report saved to ${outPath}`);
    console.log(
      `[consistency] Result: ${report.passed ? 'PASSED' : 'FAILED'} | PG users=${report.postgresql.actualUsers}/300, chats=${report.postgresql.actualChats}/297 | FS messages=${report.firestore.messagesScanned}, receipts=${report.firestore.readReceiptsScanned}, lastSeen=${report.firestore.lastSeenDocsScanned}`,
    );

    if (!report.passed) {
      process.exitCode = 1;
    }
  } finally {
    if (!poolClosed) {
      await pool.end();
    }
  }
}

main().catch((error) => {
  console.error('[consistency] Failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
