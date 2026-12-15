/* eslint-disable @typescript-eslint/no-require-imports */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const profile = process.argv[2] || process.env.TEST_PROFILE || 'smoke';
const scriptMode = process.argv[3] || 'load';
const baseUrl = (process.env.BASE_URL || 'http://localhost:5000').replace(/\/+$/, '');
const runId = process.env.TEST_RUN_ID || `${profile}-${Date.now()}`;

const k6Check = spawnSync('k6', ['version'], { encoding: 'utf-8', shell: true });
if (k6Check.status !== 0) {
  console.error('[load-runner] Grafana k6 is not installed or not in PATH.');
  console.error('Install k6 on Windows: winget install Grafana.k6  (or choco install k6)');
  console.error('Install k6 on macOS:   brew install k6');
  console.error('Docs: https://grafana.com/docs/k6/latest/set-up/install-k6/');
  process.exit(1);
}

const chatsPath = path.resolve(__dirname, '../data/chats.json');
if (!fs.existsSync(chatsPath)) {
  console.error('[load-runner] Test data not found. Run "npm run load:setup" first.');
  process.exit(1);
}

const reportsDir = path.resolve(__dirname, '../reports');
fs.mkdirSync(reportsDir, { recursive: true });

async function fetchMetricsSnapshot() {
  try {
    const res = await fetch(`${baseUrl}/metrics/json`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) {
      return null;
    }
    const body = await res.json();
    return body?.data || null;
  } catch {
    return null;
  }
}

async function main() {
  const targetScript =
    scriptMode === 'api-smoke'
      ? path.resolve(__dirname, './api-smoke-test.js')
      : path.resolve(__dirname, './chat-load-test.js');

  const samples = [];
  const before = await fetchMetricsSnapshot();
  if (before) {
    samples.push(before);
  }

  const poller = setInterval(async () => {
    const snap = await fetchMetricsSnapshot();
    if (snap) {
      samples.push(snap);
    }
  }, 5000);

  console.log(`[load-runner] Starting k6 (profile=${profile}, runId=${runId}, baseUrl=${baseUrl})`);

  const child = spawn('k6', ['run', targetScript], {
    stdio: 'inherit',
    shell: true,
    env: {
      ...process.env,
      TEST_PROFILE: profile,
      TEST_RUN_ID: runId,
      BASE_URL: baseUrl,
    },
  });

  const exitCode = await new Promise((resolve) => {
    child.on('close', (code) => resolve(code ?? 1));
  });

  clearInterval(poller);

  const after = await fetchMetricsSnapshot();
  if (after) {
    samples.push(after);
  }

  if (samples.length > 0) {
    const telemetryPath = path.join(reportsDir, `backend-telemetry-${runId}.json`);
    fs.writeFileSync(
      telemetryPath,
      JSON.stringify(
        {
          runId,
          profile,
          baseUrl,
          sampleCount: samples.length,
          firstSample: samples[0],
          lastSample: samples[samples.length - 1],
          samples,
        },
        null,
        2,
      ),
    );
    console.log(`[load-runner] Saved backend telemetry to ${telemetryPath}`);
  }

  if (scriptMode !== 'api-smoke') {
    const reportGen = spawnSync(
      process.execPath,
      [path.resolve(__dirname, './generate-report.js'), runId],
      { stdio: 'inherit', env: { ...process.env, TEST_RUN_ID: runId } },
    );
    if (reportGen.status !== 0) {
      console.warn('[load-runner] Report generation returned non-zero status.');
    }
  }

  process.exit(exitCode);
}

main().catch((error) => {
  console.error('[load-runner] Error:', error instanceof Error ? error.message : error);
  process.exit(1);
});
