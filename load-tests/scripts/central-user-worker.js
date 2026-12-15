import http from 'k6/http';
import { sleep } from 'k6';
import exec from 'k6/execution';
import {
  centralUserMetrics,
  lifecycleMetrics,
  recordHttpOutcome,
} from '../utils/metrics.js';
import { apiPost, buildMessageText, extractSentTimestamp, safeJson } from '../utils/helpers.js';

const BATCH_SIZE = 5;
const lastProcessedByChat = new Map();
let replySeq = 0;

/**
 * Concurrent conversation worker for one central user (User 1, 2, or 3).
 *
 * Strategy:
 * - Multiple k6 VUs run per central user (each owning a shard of the 99 chats).
 * - Each VU fetches a batch of conversations concurrently using k6 `http.batch()`.
 * - For each conversation with new incoming regular-user messages, the worker:
 *   1. Measures discovery latency & backlog size
 *   2. Marks the latest incoming message as read
 *   3. Sends a reply to the regular user
 *   4. Advances lastSeen monotonically
 */
export function runCentralUserWorker(slot, allChatsForCentral, config) {
  const metrics = centralUserMetrics[slot];
  if (!allChatsForCentral || allChatsForCentral.length === 0) {
    sleep(1);
    return;
  }

  const workerIndex = exec.vu.idInScenario - 1;
  const totalWorkers = Math.max(1, config.centralVusPerUser || 1);

  // Partition the 99 chats across concurrent workers for this central user
  const myChats = allChatsForCentral.filter((_, idx) => idx % totalWorkers === workerIndex);
  if (myChats.length === 0) {
    sleep(1);
    return;
  }

  // Pick a rotating concurrent batch of conversations (non-sequential fan-out)
  const iter = exec.vu.iterationInScenario;
  const startOffset = (iter * BATCH_SIZE) % myChats.length;
  const batchChats = [];
  for (let i = 0; i < Math.min(BATCH_SIZE, myChats.length); i += 1) {
    batchChats.push(myChats[(startOffset + i) % myChats.length]);
  }

  // Periodically exercise GET /user/:userId/chats for the central user (every 5th iteration)
  if (iter % 5 === 0) {
    const centralUserId = batchChats[0].centralUserId;
    const listRes = http.get(`${config.baseUrl}/user/${centralUserId}/chats`, {
      timeout: '15s',
      tags: { endpoint: 'userChats', centralSlot: String(slot) },
    });
    recordHttpOutcome('userChats', listRes);
  }

  // Fetch all conversations in this batch concurrently via http.batch()
  const batchRequests = batchChats.map((chat) => [
    'GET',
    `${config.baseUrl}/chat/${chat.chatId}/messages?userId=${chat.centralUserId}&limit=20`,
    null,
    { timeout: '15s', tags: { endpoint: 'messagesGet', centralSlot: String(slot) } },
  ]);

  const batchStart = Date.now();
  const responses = http.batch(batchRequests);

  let batchBacklog = 0;

  for (let i = 0; i < responses.length; i += 1) {
    const res = responses[i];
    const chat = batchChats[i];
    const ok = recordHttpOutcome('messagesGet', res);
    if (!ok) {
      continue;
    }

    const body = safeJson(res);
    const messages = body?.data?.messages || [];
    lifecycleMetrics.messagesFetched.add(messages.length);

    const lastSeenId = lastProcessedByChat.get(chat.chatId) || null;
    const incomingFromRegular = messages.filter((m) => m.senderId === chat.regularUserId);
    if (incomingFromRegular.length === 0) {
      continue;
    }

    let unseen = incomingFromRegular;
    if (lastSeenId) {
      const idx = incomingFromRegular.findIndex((m) => m.messageId === lastSeenId);
      unseen = idx >= 0 ? incomingFromRegular.slice(idx + 1) : incomingFromRegular.slice(-1);
    }

    if (unseen.length === 0) {
      continue;
    }

    batchBacklog += unseen.length;
    metrics.incomingDetected.add(unseen.length);

    const latestIncoming = unseen[unseen.length - 1];
    const sentTs = extractSentTimestamp(latestIncoming.text);
    if (sentTs) {
      lifecycleMetrics.discoveryLatency.add(Math.max(0, Date.now() - sentTs));
    }

    // 1. Mark latest incoming message as read
    const readStart = Date.now();
    const readCall = apiPost(
      config.baseUrl,
      `/chat/${chat.chatId}/message/${latestIncoming.messageId}/read`,
      { userId: chat.centralUserId },
      'messageRead',
      'messageRead',
    );
    if (readCall.ok) {
      lifecycleMetrics.readReceiptsMarked.add(1);
      lifecycleMetrics.readReceiptLatency.add(Date.now() - readStart);
    }

    // 2. Reply to the regular user
    const replyStart = Date.now();
    replySeq += 1;
    const replyText = buildMessageText(
      config.runId,
      exec.vu.idInTest,
      replySeq,
      config.messageSize,
    );
    const sendCall = apiPost(
      config.baseUrl,
      `/chat/${chat.chatId}/message/send`,
      { senderId: chat.centralUserId, text: replyText },
      'messageSend',
      'messageSend',
    );

    let lastSeenTargetId = latestIncoming.messageId;
    if (sendCall.ok) {
      metrics.repliesSent.add(1);
      lifecycleMetrics.messagesSent.add(1);
      lifecycleMetrics.replyLatency.add(Date.now() - replyStart);
      if (sendCall.body?.data?.messageId) {
        lastSeenTargetId = sendCall.body.data.messageId;
      }
    } else {
      metrics.failedReplies.add(1);
    }

    // 3. Advance lastSeen monotonically
    const lastSeenCall = apiPost(
      config.baseUrl,
      `/chat/${chat.chatId}/lastseen`,
      { userId: chat.centralUserId, messageId: lastSeenTargetId },
      'lastSeen',
      'lastSeen',
    );
    if (lastSeenCall.ok) {
      lifecycleMetrics.lastSeenUpdated.add(1);
    }

    lastProcessedByChat.set(chat.chatId, latestIncoming.messageId);
  }

  metrics.backlog.add(batchBacklog);
  metrics.processingLatency.add(Date.now() - batchStart);

  sleep(Math.max(0.5, (config.messageIntervalSec || 5) * 0.4));
}
