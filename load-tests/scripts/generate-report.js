/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('fs');
const path = require('path');

const reportsDir = path.resolve(__dirname, '../reports');

function findLatestFile(prefix) {
  if (!fs.existsSync(reportsDir)) {
    return null;
  }
  const files = fs
    .readdirSync(reportsDir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.json'))
    .map((f) => ({
      name: f,
      fullPath: path.join(reportsDir, f),
      mtime: fs.statSync(path.join(reportsDir, f)).mtimeMs,
    }))
    .sort((a, b) => b.mtime - a.mtime);

  return files[0] ? files[0].fullPath : null;
}

function readJsonIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return null;
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

function metricVal(metrics, name, field, fallback = null) {
  const m = metrics?.[name];
  if (!m || !m.values) {
    return fallback;
  }
  const v = m.values[field];
  return typeof v === 'number' ? Number(v.toFixed(2)) : fallback;
}

function buildHtml(report) {
  const endpointRows = Object.entries(report.endpoints)
    .map(
      ([name, stats]) => `
        <tr>
          <td><code>${name}</code></td>
          <td>${stats.avgMs ?? 'N/A'}</td>
          <td>${stats.p50Ms ?? 'N/A'}</td>
          <td>${stats.p95Ms ?? 'N/A'}</td>
          <td>${stats.p99Ms ?? 'N/A'}</td>
          <td>${stats.maxMs ?? 'N/A'}</td>
          <td>${stats.errors ?? 0}</td>
        </tr>`,
    )
    .join('');

  const centralRows = [1, 2, 3]
    .map((slot) => {
      const c = report.centralUsers[`central_${slot}`];
      return `
        <tr>
          <td>Central User ${slot}</td>
          <td>99</td>
          <td>${c.incomingDetected ?? 'N/A'}</td>
          <td>${c.repliesSent ?? 'N/A'}</td>
          <td>${c.failedReplies ?? 'N/A'}</td>
          <td>${c.avgProcessingMs ?? 'N/A'}</td>
          <td>${c.maxBacklog ?? 'N/A'}</td>
        </tr>`;
    })
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Load Test Report — ${report.configuration.runId}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; margin: 0; padding: 28px; }
    h1, h2 { margin-top: 24px; color: #f8fafc; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 14px; margin: 16px 0; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 16px; }
    .label { font-size: 12px; color: #94a3b8; text-transform: uppercase; }
    .val { font-size: 24px; font-weight: 700; margin-top: 6px; }
    table { width: 100%; border-collapse: collapse; background: #1e293b; border-radius: 10px; overflow: hidden; margin-top: 12px; }
    th, td { padding: 10px 12px; text-align: left; border-bottom: 1px solid #334155; font-size: 13px; }
    th { background: #0f172a; color: #94a3b8; }
    code { color: #a5b4fc; }
    ul { line-height: 1.7; }
  </style>
</head>
<body>
  <h1>Chat Backend Performance Report</h1>
  <p>Run ID: <code>${report.configuration.runId}</code> | Profile: <strong>${report.configuration.profile}</strong> | Generated: ${report.generatedAt}</p>

  <div class="grid">
    <div class="card"><div class="label">Total Requests</div><div class="val">${report.traffic.totalRequests ?? 'N/A'}</div></div>
    <div class="card"><div class="label">Requests / sec</div><div class="val">${report.traffic.requestsPerSecond ?? 'N/A'}</div></div>
    <div class="card"><div class="label">HTTP p95 (ms)</div><div class="val">${report.performance.p95Ms ?? 'N/A'}</div></div>
    <div class="card"><div class="label">HTTP Failure Rate (%)</div><div class="val">${report.performance.failureRatePercent ?? 'N/A'}</div></div>
    <div class="card"><div class="label">Messages Sent</div><div class="val">${report.traffic.messagesSent ?? 'N/A'}</div></div>
    <div class="card"><div class="label">Consistency Check</div><div class="val">${report.dataIntegrity.status}</div></div>
  </div>

  <h2>Per-Endpoint Latency (ms) &amp; Errors</h2>
  <table>
    <thead><tr><th>Endpoint</th><th>Avg</th><th>p50</th><th>p95</th><th>p99</th><th>Max</th><th>Errors</th></tr></thead>
    <tbody>${endpointRows}</tbody>
  </table>

  <h2>Central User Workload (99 Conversations Each)</h2>
  <table>
    <thead><tr><th>User</th><th>Chats</th><th>Incoming</th><th>Replies</th><th>Failed</th><th>Avg Proc (ms)</th><th>Max Backlog</th></tr></thead>
    <tbody>${centralRows}</tbody>
  </table>

  <h2>Backend Telemetry</h2>
  <pre>${JSON.stringify(report.backend, null, 2)}</pre>

  <h2>Bottleneck Analysis &amp; Recommendations</h2>
  <ul>${report.bottleneckAnalysis.recommendations.map((r) => `<li>${r}</li>`).join('')}</ul>
</body>
</html>`;
}

function main() {
  fs.mkdirSync(reportsDir, { recursive: true });
  const requestedRunId = process.argv[2] || process.env.TEST_RUN_ID || '';

  const k6Path = requestedRunId
    ? path.join(reportsDir, `k6-summary-${requestedRunId}.json`)
    : findLatestFile('k6-summary-');
  const k6Data = readJsonIfExists(k6Path);

  const runId = requestedRunId || k6Data?.meta?.runId || `snapshot-${Date.now()}`;
  const telemetryPath = requestedRunId
    ? path.join(reportsDir, `backend-telemetry-${requestedRunId}.json`)
    : findLatestFile('backend-telemetry-');
  const consistencyPath = requestedRunId
    ? path.join(reportsDir, `consistency-${requestedRunId}.json`)
    : findLatestFile('consistency-');

  const telemetry = readJsonIfExists(telemetryPath);
  const consistency = readJsonIfExists(consistencyPath);
  const m = k6Data?.metrics || null;

  const endpointMap = {
    'POST /chat/create': { metric: 'api_chat_create_ms', err: 'api_chat_create_errors' },
    'POST /chat/:chatId/message/send': { metric: 'api_message_send_ms', err: 'api_message_send_errors' },
    'GET /chat/:chatId/messages': { metric: 'api_messages_get_ms', err: 'api_messages_get_errors' },
    'POST /chat/:chatId/message/:messageId/read': { metric: 'api_message_read_ms', err: 'api_message_read_errors' },
    'POST /chat/:chatId/lastseen': { metric: 'api_lastseen_ms', err: 'api_lastseen_errors' },
    'GET /user/:userId/chats': { metric: 'api_user_chats_ms', err: 'api_user_chats_errors' },
  };

  const endpoints = {};
  let slowestApi = null;
  let highestErrorApi = null;

  for (const [label, keys] of Object.entries(endpointMap)) {
    const p95Ms = metricVal(m, keys.metric, 'p(95)');
    const errors = metricVal(m, keys.err, 'count', 0);
    endpoints[label] = {
      avgMs: metricVal(m, keys.metric, 'avg'),
      p50Ms: metricVal(m, keys.metric, 'med'),
      p90Ms: metricVal(m, keys.metric, 'p(90)'),
      p95Ms,
      p99Ms: metricVal(m, keys.metric, 'p(99)'),
      maxMs: metricVal(m, keys.metric, 'max'),
      errors,
    };

    if (p95Ms !== null && (!slowestApi || p95Ms > slowestApi.p95Ms)) {
      slowestApi = { endpoint: label, p95Ms };
    }
    if (errors > 0 && (!highestErrorApi || errors > highestErrorApi.errors)) {
      highestErrorApi = { endpoint: label, errors };
    }
  }

  const centralUsers = {};
  for (const slot of [1, 2, 3]) {
    centralUsers[`central_${slot}`] = {
      conversations: 99,
      incomingDetected: metricVal(m, `central_${slot}_incoming_messages`, 'count'),
      repliesSent: metricVal(m, `central_${slot}_replies_sent`, 'count'),
      failedReplies: metricVal(m, `central_${slot}_failed_replies`, 'count'),
      avgProcessingMs: metricVal(m, `central_${slot}_processing_latency_ms`, 'avg'),
      maxBacklog: metricVal(m, `central_${slot}_backlog`, 'max'),
    };
  }

  const lastSnap = telemetry?.lastSample || null;
  const recommendations = [];
  if (slowestApi) {
    recommendations.push(`Slowest endpoint by p95 latency: ${slowestApi.endpoint} (${slowestApi.p95Ms} ms).`);
  }
  if (highestErrorApi) {
    recommendations.push(`Highest error count endpoint: ${highestErrorApi.endpoint} (${highestErrorApi.errors} errors).`);
  }
  if ((metricVal(m, 'http_429_rate_limited_total', 'count', 0) || 0) > 0) {
    recommendations.push(
      'Rate limiter triggered HTTP 429. Key rate limiting by authenticated userId instead of shared IP and tune SEND_MESSAGE_RATE_LIMIT_MAX.',
    );
  }
  if (lastSnap?.postgresql?.poolUtilizationPercent >= 70) {
    recommendations.push(
      `PostgreSQL pool utilization reached ${lastSnap.postgresql.poolUtilizationPercent}%. Increase PG_POOL_MAX, use Neon pooled connection string, and cache chat membership lookups.`,
    );
  }
  if (recommendations.length === 0) {
    recommendations.push(
      'Run a full k6 profile (smoke -> normal -> 300 -> stress) with backend telemetry enabled to populate live bottleneck findings.',
    );
  }

  const report = {
    generatedAt: new Date().toISOString(),
    configuration: {
      runId,
      profile: k6Data?.meta?.profile || 'unavailable',
      baseUrl: k6Data?.meta?.baseUrl || telemetry?.baseUrl || 'unavailable',
      totalUsers: 300,
      centralUsers: 3,
      regularUsers: 297,
      conversations: 297,
      messageIntervalSec: k6Data?.meta?.messageIntervalSec ?? 'unavailable',
    },
    traffic: {
      totalRequests: metricVal(m, 'http_reqs', 'count'),
      requestsPerSecond: metricVal(m, 'http_reqs', 'rate'),
      http2xx: metricVal(m, 'http_2xx_total', 'count'),
      http4xx: metricVal(m, 'http_4xx_total', 'count'),
      http5xx: metricVal(m, 'http_5xx_total', 'count'),
      rateLimited429: metricVal(m, 'http_429_rate_limited_total', 'count'),
      messagesSent: metricVal(m, 'messages_sent_total', 'count'),
      messagesFetched: metricVal(m, 'messages_fetched_total', 'count'),
      readReceipts: metricVal(m, 'read_receipts_total', 'count'),
      lastSeenUpdates: metricVal(m, 'last_seen_updates_total', 'count'),
    },
    performance: {
      avgMs: metricVal(m, 'http_req_duration', 'avg'),
      p50Ms: metricVal(m, 'http_req_duration', 'med'),
      p90Ms: metricVal(m, 'http_req_duration', 'p(90)'),
      p95Ms: metricVal(m, 'http_req_duration', 'p(95)'),
      p99Ms: metricVal(m, 'http_req_duration', 'p(99)'),
      maxMs: metricVal(m, 'http_req_duration', 'max'),
      failureRatePercent:
        metricVal(m, 'http_req_failed', 'rate') !== null
          ? Number((metricVal(m, 'http_req_failed', 'rate') * 100).toFixed(2))
          : null,
      messageDiscoveryP95Ms: metricVal(m, 'message_discovery_latency_ms', 'p(95)'),
      replyLatencyP95Ms: metricVal(m, 'reply_latency_ms', 'p(95)'),
    },
    endpoints,
    centralUsers,
    backend: lastSnap
      ? {
          cpuPercent: lastSnap.process.cpuPercent,
          memoryMb: lastSnap.process.memoryMb,
          eventLoopLagMs: lastSnap.process.eventLoopLagMs,
          postgresql: lastSnap.postgresql,
          firestore: lastSnap.firestore,
        }
      : 'unavailable (backend /metrics/json not captured for this run)',
    dataIntegrity: consistency
      ? {
          status: consistency.passed ? 'PASSED' : 'FAILED',
          postgresql: consistency.postgresql,
          firestore: {
            messagesScanned: consistency.firestore.messagesScanned,
            duplicateClientMessageIds: consistency.firestore.duplicateClientMessageIds.length,
            invalidSenderMessages: consistency.firestore.invalidSenderMessages.length,
            selfReadReceipts: consistency.firestore.selfReadReceipts.length,
            invalidLastSeenDocs: consistency.firestore.invalidLastSeenDocs.length,
            orderingViolations: consistency.firestore.orderingViolations.length,
          },
        }
      : { status: 'UNAVAILABLE (run npm run load:consistency)' },
    bottleneckAnalysis: {
      slowestApi: slowestApi || 'unavailable',
      highestErrorApi: highestErrorApi || 'none observed',
      recommendations,
    },
  };

  const jsonPath = path.join(reportsDir, `report-${runId}.json`);
  const csvPath = path.join(reportsDir, `metrics-${runId}.csv`);
  const htmlPath = path.join(reportsDir, `dashboard-${runId}.html`);

  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));

  const csvLines = ['endpoint,avg_ms,p50_ms,p90_ms,p95_ms,p99_ms,max_ms,errors'];
  for (const [ep, s] of Object.entries(endpoints)) {
    csvLines.push(
      `"${ep}",${s.avgMs ?? ''},${s.p50Ms ?? ''},${s.p90Ms ?? ''},${s.p95Ms ?? ''},${s.p99Ms ?? ''},${s.maxMs ?? ''},${s.errors ?? 0}`,
    );
  }
  fs.writeFileSync(csvPath, `${csvLines.join('\n')}\n`);
  fs.writeFileSync(htmlPath, buildHtml(report));

  console.log(`[report] Generated:\n  - ${jsonPath}\n  - ${csvPath}\n  - ${htmlPath}`);
}

main();
