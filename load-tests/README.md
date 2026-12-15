# Chat Backend Load Testing, Stress Testing & Performance Monitoring

A practical, reproducible performance-testing suite built with **Grafana k6**, **Node.js**, **Prometheus**, and **Grafana** to benchmark the Chat Backend API under 300+ concurrent active users.

## 1. Pre-Test Backend Architecture Assessment

Inspecting `src/` revealed the following expected bottlenecks under high concurrency:

1. **IP-Based Message Rate Limiter (`src/modules/messages/message.routes.ts`):** Defaults to `60 req/min` per IP. When running local k6 tests from a single machine (`127.0.0.1`), all 300 virtual users share one IP bucket. For load testing, raise `SEND_MESSAGE_RATE_LIMIT_MAX` in `.env` (production default stays `60`).
2. **Neon PostgreSQL Connection Pool (`src/config/database.ts`):** Default `PG_POOL_MAX=10`. Every `sendMessage`, `getMessages`, `markMessageAsRead`, and `updateLastSeen` executes a PostgreSQL membership check (`ChatService.assertChatMembership`), and `sendMessage` executes a second write (`touchUpdatedAt`). At ~100ms Neon RTT, 10 connections cap out around ~100 DB queries/sec before requests queue.
3. **Uncached Membership Lookups:** Every Firestore call pays a PostgreSQL round-trip first.
4. **Firestore Write + Read-Back in Transactions:** Both `ReadReceiptService` and `LastSeenService` execute a Firestore transaction followed by a post-commit `.get()` to return `serverTimestamp`, doubling Firestore read latency per update.
5. **REST Polling Amplification:** Because the backend is REST-only (no WebSockets), central users handling 99 conversations must poll `GET /chat/:chatId/messages`. Polling measures **message discovery latency** rather than real-time push latency.

## 2. 300-User Scenario Topology

`npm run load:setup` idempotently provisions:

- **300 unique test users** (`*.lt300@loadtest.chatapi.local`):
  - **Central Users:** User 1, User 2, User 3
  - **Regular Users:** User 4 .. User 300 (297 users)
- **297 direct conversations** created via `POST /chat/create`:
  - User 4 -> User 1, User 5 -> User 2, User 6 -> User 3, User 7 -> User 1, ...
  - Exactly **99 conversations per central user**, 2 members per chat, zero group chats.

## 3. Central-User Concurrent Worker Design

Instead of processing 99 chats sequentially, `load-tests/scripts/central-user-worker.js` runs three independent k6 scenarios (`central_user_1`, `central_user_2`, `central_user_3`):

- Each central user runs multiple concurrent k6 VUs (`CENTRAL_WORKERS_PER_USER`, default `3`), each sharded across a subset of that central user's 99 chats.
- Each worker uses `http.batch()` to poll 5 conversations concurrently, then marks incoming messages as read, sends replies, and advances `lastSeen` monotonically.
- Independent metrics (`central_1_*`, `central_2_*`, `central_3_*`) track incoming messages, replies, failed replies, processing latency, and conversation backlog.

**Architecture Limitation:** k6 VUs do not share in-memory JavaScript state across VUs, so per-conversation deduplication relies on deterministic sharding (`idx % totalWorkers === workerIndex`) so each chat is owned by one central worker VU.

## 4. Prerequisites

1. **Backend running** (`npm run dev` or `npm start`) with `.env` configured for Neon PostgreSQL and Cloud Firestore.
2. **Grafana k6** installed in PATH:
   - Windows: `winget install Grafana.k6` (or `choco install k6`)
   - macOS: `brew install k6`
3. *(Optional)* **Docker** for live Prometheus + Grafana dashboards (`load-tests/monitoring/docker-compose.yml`).

## 5. Commands

```bash
# 1. Create 300 users & 297 direct chats (idempotent)
npm run load:setup

# 2. Functional + negative test of all 6 APIs
npm run load:api-smoke

# 3. Load profiles
npm run load:smoke       # Profile A: 5 users, 1m
npm run load:normal      # Profile B: 50 users, 3m
npm run load:medium      # Profile C: 100 users, 5m
npm run load:300         # Profile D: 300 users, 10m
npm run load:500         # Profile E: 500 users, 5m
npm run load:stress      # Profile F: 300 -> 400 -> 500 -> 700 -> 1000 (auto-aborts on critical limits)
npm run load:endurance   # Profile G: 300 users, 30m

# 4. Validate PostgreSQL & Firestore data consistency
npm run load:consistency

# 5. Generate JSON + CSV + HTML reports from latest run
npm run load:report

# 6. Safely delete ONLY load-test users, chats, and Firestore docs
npm run load:cleanup
```

### Configurable Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `BASE_URL` | `http://localhost:5000` | Target backend URL |
| `TEST_PROFILE` | `smoke` | `smoke`, `normal`, `medium`, `target`, `heavy`, `stress`, `endurance` |
| `TARGET_USERS` | Profile default | Override target VU count |
| `TEST_DURATION` | Profile default | Override steady-state duration (e.g. `45m`) |
| `RAMP_UP_DURATION` | Profile default | Override ramp-up duration |
| `MESSAGE_INTERVAL` | `5` | Seconds between regular-user message cycles |
| `MESSAGE_SIZE` | `mixed` | `short`, `medium`, `long`, or `mixed` |
| `CENTRAL_WORKERS_PER_USER` | `3` | Concurrent k6 VUs per central user |
| `ABORT_ON_THRESHOLD` | `false` (`true` for stress) | Auto-abort when safety limits are breached |
| `SEND_MESSAGE_RATE_LIMIT_MAX` | `60` | Backend `.env` rate limit override for load testing |
| `PG_POOL_MAX` | `10` | Backend `.env` PostgreSQL pool size |

## 6. Live Monitoring (Prometheus + Grafana)

The backend exposes lightweight metrics at `GET /metrics` (Prometheus format) and `GET /metrics/json` (enabled by default in development; control with `ENABLE_METRICS=true|false`).

Start Prometheus (`:9090`) and Grafana (`:3001`, login `admin`/`admin`):

```bash
cd load-tests/monitoring
docker compose up -d
```

Open `http://localhost:3001` -> **Dashboards -> Chat Performance -> Chat Backend Load & Performance Monitor**.

## 7. Breaking-Point Degradation Criteria

Configured in `load-tests/config/load-profiles.js`:
- Warning threshold: `p95 < 1000 ms`, HTTP error rate `< 1%`
- Safety auto-abort (stress profile): `p95 < 5000 ms` and error rate `< 15%` evaluated after a 30s warm-up window.

## 8. Safety Guarantees

- `setup-test-data.js` and `cleanup-test-data.js` refuse to run when `NODE_ENV=production` unless explicitly overridden.
- `cleanup-test-data.js` only deletes users matching `%.<namespace>@loadtest.chatapi.local` and chats whose members are exclusively those test users. Real users, chats, and messages are never touched.
