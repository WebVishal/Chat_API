import { sleep } from 'k6';
import { SharedArray } from 'k6/data';
import exec from 'k6/execution';
import { buildProfileConfig } from '../config/load-profiles.js';
import { apiGet, apiPost, buildMessageText, extractSentTimestamp } from '../utils/helpers.js';
import { lifecycleMetrics } from '../utils/metrics.js';
import { runCentralUserWorker } from './central-user-worker.js';

const config = buildProfileConfig(__ENV);

const chatsDataset = new SharedArray('chatsDataset', () => {
  const parsed = JSON.parse(open('../data/chats.json'));
  return parsed.chats;
});

const centralSlotChats = {
  1: chatsDataset.filter((c) => c.centralSlot === 1),
  2: chatsDataset.filter((c) => c.centralSlot === 2),
  3: chatsDataset.filter((c) => c.centralSlot === 3),
};

export const options = {
  scenarios: config.scenarios,
  thresholds: config.thresholds,
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

let regularSeq = 0;
let lastReadMessageId = null;
let lastSeenMessageId = null;

export function regularUserScenario() {
  const assignmentIndex = (exec.vu.idInScenario - 1) % chatsDataset.length;
  const chat = chatsDataset[assignmentIndex];
  const userId = chat.regularUserId;

  // 1. On first iteration for this VU, fetch user's chat list
  if (exec.vu.iterationInScenario === 0) {
    apiGet(config.baseUrl, `/user/${userId}/chats`, 'userChats', 'userChats');
  }

  // 2. Fetch recent messages (polling discovery)
  const fetchCall = apiGet(
    config.baseUrl,
    `/chat/${chat.chatId}/messages?userId=${userId}&limit=50`,
    'messagesGet',
    'messagesGet',
  );

  if (fetchCall.ok) {
    const messages = fetchCall.body?.data?.messages || [];
    lifecycleMetrics.messagesFetched.add(messages.length);

    // 3. Mark latest incoming reply from central user as read
    const incomingFromCentral = messages.filter((m) => m.senderId === chat.centralUserId);
    const latestIncoming = incomingFromCentral[incomingFromCentral.length - 1];

    if (latestIncoming && latestIncoming.messageId !== lastReadMessageId) {
      const sentTs = extractSentTimestamp(latestIncoming.text);
      if (sentTs) {
        lifecycleMetrics.discoveryLatency.add(Math.max(0, Date.now() - sentTs));
      }

      const readStart = Date.now();
      const readCall = apiPost(
        config.baseUrl,
        `/chat/${chat.chatId}/message/${latestIncoming.messageId}/read`,
        { userId },
        'messageRead',
        'messageRead',
      );
      if (readCall.ok) {
        lastReadMessageId = latestIncoming.messageId;
        lifecycleMetrics.readReceiptsMarked.add(1);
        lifecycleMetrics.readReceiptLatency.add(Date.now() - readStart);
      }
    }

    // 4. Advance last seen pointer to newest message in the chat
    const newestMessage = messages[messages.length - 1];
    if (newestMessage && newestMessage.messageId !== lastSeenMessageId) {
      const lsCall = apiPost(
        config.baseUrl,
        `/chat/${chat.chatId}/lastseen`,
        { userId, messageId: newestMessage.messageId },
        'lastSeen',
        'lastSeen',
      );
      if (lsCall.ok) {
        lastSeenMessageId = newestMessage.messageId;
        lifecycleMetrics.lastSeenUpdated.add(1);
      }
    }
  }

  // 5. Send a new realistic message to assigned central user
  regularSeq += 1;
  const text = buildMessageText(config.runId, exec.vu.idInTest, regularSeq, config.messageSize);
  const sendCall = apiPost(
    config.baseUrl,
    `/chat/${chat.chatId}/message/send`,
    { senderId: userId, text },
    'messageSend',
    'messageSend',
  );
  if (sendCall.ok) {
    lifecycleMetrics.messagesSent.add(1);
  }

  // Jittered think time so VUs don't fire in lockstep
  const jitter = 0.75 + Math.random() * 0.5;
  sleep(Math.max(0.5, config.messageIntervalSec * jitter));
}

export function centralUser1Scenario() {
  runCentralUserWorker(1, centralSlotChats[1], config);
}

export function centralUser2Scenario() {
  runCentralUserWorker(2, centralSlotChats[2], config);
}

export function centralUser3Scenario() {
  runCentralUserWorker(3, centralSlotChats[3], config);
}

export function handleSummary(data) {
  const reportFile = `load-tests/reports/k6-summary-${config.runId}.json`;
  const payload = {
    meta: {
      runId: config.runId,
      profile: config.name,
      description: config.description,
      baseUrl: config.baseUrl,
      messageIntervalSec: config.messageIntervalSec,
      messageSize: config.messageSize,
      generatedAt: new Date().toISOString(),
    },
    metrics: data.metrics,
    root_group: data.root_group,
  };

  return {
    [reportFile]: JSON.stringify(payload, null, 2),
  };
}
