import http from 'k6/http';
import { recordHttpOutcome } from './metrics.js';

const SHORT_MESSAGES = [
  'Hello!',
  'Are you available?',
  'Quick check-in.',
  'Got it, thanks!',
  'Sounds good.',
];

const MEDIUM_MESSAGES = [
  'Please check this update and let me know if anything needs adjustment.',
  'Can you send me the details before the afternoon review?',
  'Let us discuss this tomorrow morning once the deployment finishes.',
  'I reviewed the latest numbers and everything looks aligned with the plan.',
];

const LONG_MESSAGES = [
  'Following up on our earlier conversation: I verified the latest staging metrics, confirmed the schema changes are backward-compatible, and documented the rollout steps so the team can review them before we proceed.',
  'Here is a full summary of the current status: user onboarding is running smoothly, database migrations have been validated against the test branch, and we are ready to run the next concurrency benchmark.',
];

export function buildMessageText(runId, vuId, seq, sizeMode) {
  let pool = SHORT_MESSAGES;
  if (sizeMode === 'medium') {
    pool = MEDIUM_MESSAGES;
  } else if (sizeMode === 'long') {
    pool = LONG_MESSAGES;
  } else if (sizeMode === 'mixed') {
    const bucket = seq % 3;
    pool = bucket === 0 ? SHORT_MESSAGES : bucket === 1 ? MEDIUM_MESSAGES : LONG_MESSAGES;
  }

  const base = pool[(vuId + seq) % pool.length];
  const uniqueId = `${vuId}-${seq}-${Date.now()}`;
  return `${base} [run:${runId}][mid:${uniqueId}][ts:${Date.now()}]`;
}

export function extractSentTimestamp(text) {
  if (typeof text !== 'string') {
    return null;
  }
  const match = text.match(/\[ts:(\d+)\]/);
  return match ? Number(match[1]) : null;
}

export function safeJson(response) {
  try {
    return response.json();
  } catch {
    return null;
  }
}

export function apiPost(baseUrl, path, payload, endpointKey, tagName) {
  const res = http.post(`${baseUrl}${path}`, JSON.stringify(payload), {
    headers: { 'Content-Type': 'application/json' },
    timeout: '15s',
    tags: { endpoint: tagName || endpointKey },
  });
  const ok = recordHttpOutcome(endpointKey, res);
  return { res, ok, body: safeJson(res) };
}

export function apiGet(baseUrl, path, endpointKey, tagName) {
  const res = http.get(`${baseUrl}${path}`, {
    timeout: '15s',
    tags: { endpoint: tagName || endpointKey },
  });
  const ok = recordHttpOutcome(endpointKey, res);
  return { res, ok, body: safeJson(res) };
}
