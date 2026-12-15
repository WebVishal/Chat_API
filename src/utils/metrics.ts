import { monitorEventLoopDelay } from 'perf_hooks';

const MAX_SAMPLES = 1000;
const SLOW_QUERY_MS = 200;

interface LatencySummary {
  count: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
}

class RollingSamples {
  private readonly values: number[] = [];
  private cursor = 0;
  private totalCount = 0;
  private totalSum = 0;
  private maxVal = 0;

  record(ms: number): void {
    this.totalCount += 1;
    this.totalSum += ms;
    if (ms > this.maxVal) {
      this.maxVal = ms;
    }

    if (this.values.length < MAX_SAMPLES) {
      this.values.push(ms);
    } else {
      this.values[this.cursor] = ms;
      this.cursor = (this.cursor + 1) % MAX_SAMPLES;
    }
  }

  summarize(): LatencySummary {
    if (this.values.length === 0) {
      return { count: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0 };
    }

    const sorted = [...this.values].sort((a, b) => a - b);
    const pick = (p: number): number => {
      const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
      return Number((sorted[idx] ?? 0).toFixed(2));
    };

    return {
      count: this.totalCount,
      avgMs: Number((this.totalSum / this.totalCount).toFixed(2)),
      p50Ms: pick(50),
      p95Ms: pick(95),
      p99Ms: pick(99),
      maxMs: Number(this.maxVal.toFixed(2)),
    };
  }
}

interface RouteMetricBucket {
  requests: number;
  errors: number;
  latency: RollingSamples;
}

export interface PoolSnapshot {
  totalCount: number;
  idleCount: number;
  waitingCount: number;
  maxConnections: number;
}

const eventLoopHistogram = monitorEventLoopDelay({ resolution: 20 });
eventLoopHistogram.enable();

let lastCpuUsage = process.cpuUsage();
let lastCpuTime = process.hrtime.bigint();

const httpState = {
  activeRequests: 0,
  totalRequests: 0,
  status2xx: 0,
  status4xx: 0,
  status5xx: 0,
  unhandledErrors: 0,
  latency: new RollingSamples(),
  routes: new Map<string, RouteMetricBucket>(),
};

const pgState = {
  queriesTotal: 0,
  slowQueriesTotal: 0,
  errorsTotal: 0,
  latency: new RollingSamples(),
};

const firestoreState = {
  readsTotal: 0,
  writesTotal: 0,
  errorsTotal: 0,
  readLatency: new RollingSamples(),
  writeLatency: new RollingSamples(),
};

let poolStatsProvider: (() => PoolSnapshot) | null = null;

export function registerPoolStatsProvider(provider: () => PoolSnapshot): void {
  poolStatsProvider = provider;
}

export function onHttpRequestStart(): void {
  httpState.activeRequests += 1;
}

export function onHttpRequestFinish(routeKey: string, statusCode: number, durationMs: number): void {
  httpState.activeRequests = Math.max(0, httpState.activeRequests - 1);
  httpState.totalRequests += 1;
  httpState.latency.record(durationMs);

  if (statusCode >= 500) {
    httpState.status5xx += 1;
  } else if (statusCode >= 400) {
    httpState.status4xx += 1;
  } else if (statusCode >= 200 && statusCode < 300) {
    httpState.status2xx += 1;
  }

  let bucket = httpState.routes.get(routeKey);
  if (!bucket) {
    bucket = { requests: 0, errors: 0, latency: new RollingSamples() };
    httpState.routes.set(routeKey, bucket);
  }
  bucket.requests += 1;
  if (statusCode >= 400) {
    bucket.errors += 1;
  }
  bucket.latency.record(durationMs);
}

export function recordUnhandledError(): void {
  httpState.unhandledErrors += 1;
}

export function recordPgQuery(durationMs: number, failed: boolean): void {
  pgState.queriesTotal += 1;
  pgState.latency.record(durationMs);
  if (durationMs >= SLOW_QUERY_MS) {
    pgState.slowQueriesTotal += 1;
  }
  if (failed) {
    pgState.errorsTotal += 1;
  }
}

export function recordFirestoreOp(kind: 'read' | 'write', durationMs: number, failed: boolean): void {
  if (kind === 'read') {
    firestoreState.readsTotal += 1;
    firestoreState.readLatency.record(durationMs);
  } else {
    firestoreState.writesTotal += 1;
    firestoreState.writeLatency.record(durationMs);
  }
  if (failed) {
    firestoreState.errorsTotal += 1;
  }
}

function sampleCpuPercent(): number {
  const now = process.hrtime.bigint();
  const elapsedMicros = Number(now - lastCpuTime) / 1000;
  const diff = process.cpuUsage(lastCpuUsage);
  lastCpuUsage = process.cpuUsage();
  lastCpuTime = now;

  if (elapsedMicros <= 0) {
    return 0;
  }

  const cpuPercent = ((diff.user + diff.system) / elapsedMicros) * 100;
  return Number(Math.max(0, cpuPercent).toFixed(2));
}

export function getMetricsSnapshot() {
  const memory = process.memoryUsage();
  const pool = poolStatsProvider
    ? poolStatsProvider()
    : { totalCount: 0, idleCount: 0, waitingCount: 0, maxConnections: 10 };

  const routes: Record<string, { requests: number; errors: number; latency: LatencySummary }> = {};
  for (const [key, bucket] of httpState.routes.entries()) {
    routes[key] = {
      requests: bucket.requests,
      errors: bucket.errors,
      latency: bucket.latency.summarize(),
    };
  }

  return {
    timestamp: new Date().toISOString(),
    process: {
      uptimeSeconds: Number(process.uptime().toFixed(2)),
      cpuPercent: sampleCpuPercent(),
      memoryMb: {
        rss: Number((memory.rss / (1024 * 1024)).toFixed(2)),
        heapUsed: Number((memory.heapUsed / (1024 * 1024)).toFixed(2)),
        heapTotal: Number((memory.heapTotal / (1024 * 1024)).toFixed(2)),
        external: Number((memory.external / (1024 * 1024)).toFixed(2)),
      },
      eventLoopLagMs: {
        mean: Number((eventLoopHistogram.mean / 1e6).toFixed(2)),
        p95: Number((eventLoopHistogram.percentile(95) / 1e6).toFixed(2)),
        p99: Number((eventLoopHistogram.percentile(99) / 1e6).toFixed(2)),
        max: Number((eventLoopHistogram.max / 1e6).toFixed(2)),
      },
    },
    http: {
      activeRequests: httpState.activeRequests,
      totalRequests: httpState.totalRequests,
      status2xx: httpState.status2xx,
      status4xx: httpState.status4xx,
      status5xx: httpState.status5xx,
      unhandledErrors: httpState.unhandledErrors,
      latency: httpState.latency.summarize(),
      routes,
    },
    postgresql: {
      pool,
      poolUtilizationPercent:
        pool.maxConnections > 0
          ? Number((((pool.totalCount - pool.idleCount) / pool.maxConnections) * 100).toFixed(2))
          : 0,
      queriesTotal: pgState.queriesTotal,
      slowQueriesTotal: pgState.slowQueriesTotal,
      errorsTotal: pgState.errorsTotal,
      latency: pgState.latency.summarize(),
    },
    firestore: {
      readsTotal: firestoreState.readsTotal,
      writesTotal: firestoreState.writesTotal,
      errorsTotal: firestoreState.errorsTotal,
      readLatency: firestoreState.readLatency.summarize(),
      writeLatency: firestoreState.writeLatency.summarize(),
    },
  };
}

export function formatPrometheusMetrics(): string {
  const s = getMetricsSnapshot();
  const lines: string[] = [
    '# HELP chat_http_active_requests Current active in-flight HTTP requests',
    '# TYPE chat_http_active_requests gauge',
    `chat_http_active_requests ${s.http.activeRequests}`,
    '# HELP chat_http_requests_total Total HTTP requests by status class',
    '# TYPE chat_http_requests_total counter',
    `chat_http_requests_total{class="2xx"} ${s.http.status2xx}`,
    `chat_http_requests_total{class="4xx"} ${s.http.status4xx}`,
    `chat_http_requests_total{class="5xx"} ${s.http.status5xx}`,
    '# HELP chat_http_request_duration_ms HTTP request duration summary in ms',
    '# TYPE chat_http_request_duration_ms gauge',
    `chat_http_request_duration_ms{quantile="0.5"} ${s.http.latency.p50Ms}`,
    `chat_http_request_duration_ms{quantile="0.95"} ${s.http.latency.p95Ms}`,
    `chat_http_request_duration_ms{quantile="0.99"} ${s.http.latency.p99Ms}`,
    '# HELP chat_nodejs_cpu_percent Process CPU usage percentage',
    '# TYPE chat_nodejs_cpu_percent gauge',
    `chat_nodejs_cpu_percent ${s.process.cpuPercent}`,
    '# HELP chat_nodejs_memory_mb Process memory usage in MB',
    '# TYPE chat_nodejs_memory_mb gauge',
    `chat_nodejs_memory_mb{type="rss"} ${s.process.memoryMb.rss}`,
    `chat_nodejs_memory_mb{type="heap_used"} ${s.process.memoryMb.heapUsed}`,
    `chat_nodejs_memory_mb{type="heap_total"} ${s.process.memoryMb.heapTotal}`,
    '# HELP chat_nodejs_event_loop_lag_ms Event loop delay in ms',
    '# TYPE chat_nodejs_event_loop_lag_ms gauge',
    `chat_nodejs_event_loop_lag_ms{stat="mean"} ${s.process.eventLoopLagMs.mean}`,
    `chat_nodejs_event_loop_lag_ms{stat="p95"} ${s.process.eventLoopLagMs.p95}`,
    `chat_nodejs_event_loop_lag_ms{stat="p99"} ${s.process.eventLoopLagMs.p99}`,
    '# HELP chat_pg_pool_connections PostgreSQL pool connection counts',
    '# TYPE chat_pg_pool_connections gauge',
    `chat_pg_pool_connections{state="total"} ${s.postgresql.pool.totalCount}`,
    `chat_pg_pool_connections{state="idle"} ${s.postgresql.pool.idleCount}`,
    `chat_pg_pool_connections{state="waiting"} ${s.postgresql.pool.waitingCount}`,
    `chat_pg_pool_connections{state="max"} ${s.postgresql.pool.maxConnections}`,
    '# HELP chat_pg_queries_total PostgreSQL query counts',
    '# TYPE chat_pg_queries_total counter',
    `chat_pg_queries_total{type="all"} ${s.postgresql.queriesTotal}`,
    `chat_pg_queries_total{type="slow"} ${s.postgresql.slowQueriesTotal}`,
    `chat_pg_queries_total{type="error"} ${s.postgresql.errorsTotal}`,
    '# HELP chat_pg_query_duration_ms PostgreSQL query latency in ms',
    '# TYPE chat_pg_query_duration_ms gauge',
    `chat_pg_query_duration_ms{quantile="0.95"} ${s.postgresql.latency.p95Ms}`,
    '# HELP chat_firestore_ops_total Firestore operation counts',
    '# TYPE chat_firestore_ops_total counter',
    `chat_firestore_ops_total{type="read"} ${s.firestore.readsTotal}`,
    `chat_firestore_ops_total{type="write"} ${s.firestore.writesTotal}`,
    `chat_firestore_ops_total{type="error"} ${s.firestore.errorsTotal}`,
    '# HELP chat_firestore_duration_ms Firestore operation latency p95 in ms',
    '# TYPE chat_firestore_duration_ms gauge',
    `chat_firestore_duration_ms{type="read",quantile="0.95"} ${s.firestore.readLatency.p95Ms}`,
    `chat_firestore_duration_ms{type="write",quantile="0.95"} ${s.firestore.writeLatency.p95Ms}`,
  ];

  for (const [route, bucket] of Object.entries(s.http.routes)) {
    const escaped = route.replace(/"/g, '\\"');
    lines.push(`chat_http_route_requests_total{route="${escaped}"} ${bucket.requests}`);
    lines.push(`chat_http_route_errors_total{route="${escaped}"} ${bucket.errors}`);
    lines.push(`chat_http_route_p95_ms{route="${escaped}"} ${bucket.latency.p95Ms}`);
  }

  return `${lines.join('\n')}\n`;
}
