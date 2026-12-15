import { Counter, Gauge, Rate, Trend } from 'k6/metrics';

export const endpointLatency = {
  chatCreate: new Trend('api_chat_create_ms', true),
  messageSend: new Trend('api_message_send_ms', true),
  messagesGet: new Trend('api_messages_get_ms', true),
  messageRead: new Trend('api_message_read_ms', true),
  lastSeen: new Trend('api_lastseen_ms', true),
  userChats: new Trend('api_user_chats_ms', true),
};

export const endpointErrors = {
  chatCreate: new Counter('api_chat_create_errors'),
  messageSend: new Counter('api_message_send_errors'),
  messagesGet: new Counter('api_messages_get_errors'),
  messageRead: new Counter('api_message_read_errors'),
  lastSeen: new Counter('api_lastseen_errors'),
  userChats: new Counter('api_user_chats_errors'),
};

export const httpStatusCounters = {
  s2xx: new Counter('http_2xx_total'),
  s4xx: new Counter('http_4xx_total'),
  s5xx: new Counter('http_5xx_total'),
  rateLimited: new Counter('http_429_rate_limited_total'),
  timeouts: new Counter('http_timeout_total'),
};

export const lifecycleMetrics = {
  messagesSent: new Counter('messages_sent_total'),
  messagesFetched: new Counter('messages_fetched_total'),
  readReceiptsMarked: new Counter('read_receipts_total'),
  lastSeenUpdated: new Counter('last_seen_updates_total'),
  discoveryLatency: new Trend('message_discovery_latency_ms', true),
  replyLatency: new Trend('reply_latency_ms', true),
  readReceiptLatency: new Trend('read_receipt_latency_ms', true),
  operationSuccessRate: new Rate('chat_operation_success_rate'),
};

export const centralUserMetrics = {
  1: {
    incomingDetected: new Counter('central_1_incoming_messages'),
    repliesSent: new Counter('central_1_replies_sent'),
    failedReplies: new Counter('central_1_failed_replies'),
    processingLatency: new Trend('central_1_processing_latency_ms', true),
    backlog: new Gauge('central_1_backlog'),
  },
  2: {
    incomingDetected: new Counter('central_2_incoming_messages'),
    repliesSent: new Counter('central_2_replies_sent'),
    failedReplies: new Counter('central_2_failed_replies'),
    processingLatency: new Trend('central_2_processing_latency_ms', true),
    backlog: new Gauge('central_2_backlog'),
  },
  3: {
    incomingDetected: new Counter('central_3_incoming_messages'),
    repliesSent: new Counter('central_3_replies_sent'),
    failedReplies: new Counter('central_3_failed_replies'),
    processingLatency: new Trend('central_3_processing_latency_ms', true),
    backlog: new Gauge('central_3_backlog'),
  },
};

export function recordHttpOutcome(endpointKey, response) {
  const duration = response && response.timings ? response.timings.duration : 0;
  if (endpointLatency[endpointKey]) {
    endpointLatency[endpointKey].add(duration);
  }

  const status = response ? response.status : 0;
  if (status === 0) {
    httpStatusCounters.timeouts.add(1);
    if (endpointErrors[endpointKey]) {
      endpointErrors[endpointKey].add(1);
    }
    lifecycleMetrics.operationSuccessRate.add(false);
    return false;
  }

  if (status >= 200 && status < 300) {
    httpStatusCounters.s2xx.add(1);
    lifecycleMetrics.operationSuccessRate.add(true);
    return true;
  }

  if (status === 429) {
    httpStatusCounters.rateLimited.add(1);
  }
  if (status >= 500) {
    httpStatusCounters.s5xx.add(1);
  } else if (status >= 400) {
    httpStatusCounters.s4xx.add(1);
  }

  if (endpointErrors[endpointKey]) {
    endpointErrors[endpointKey].add(1);
  }
  lifecycleMetrics.operationSuccessRate.add(false);
  return false;
}
