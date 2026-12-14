# Scalable Chat Backend API

A production-oriented chat backend built with **Node.js**, **TypeScript (strict mode)**, **Express.js**, **Neon PostgreSQL**, and **Firebase Cloud Firestore**.

## 1. Project Overview

This service provides the core backend APIs for a scalable messaging system:

- Direct chat creation with database-enforced duplicate prevention and concurrency safety
- Chat membership authorization across all message, read-receipt, and last-seen operations
- Cursor-paginated message history with deterministic tie-breaking for equal timestamps
- Idempotent per-message read receipts
- Monotonically advancing per-chat last-seen tracking
- N+1-free user chat listing ordered by most recent activity

## 2. Architecture

### Hybrid Data Store Design: Why PostgreSQL + Firestore?

- **Neon PostgreSQL** stores relational entities (`users`, `chats`, `chat_members`). These records require strict referential integrity, unique constraints (such as preventing duplicate direct chats between two users), ACID transactions, and relational joins/aggregations (such as listing a user's chats with all member IDs in one query).
- **Cloud Firestore** stores high-volume, append-heavy messaging data (`messages`, `readReceipts`, `lastSeen`). Document subcollections scoped by `chatId` scale horizontally for chat timelines, support server-side timestamps, and enable low-latency cursor pagination without burdening the relational database with millions of message rows.

### Cross-Store Consistency

PostgreSQL and Firestore do not share a distributed transaction:

- Relational writes (`chats` + `chat_members`) execute inside a single PostgreSQL transaction.
- Message writes, read receipts, and last-seen updates use Firestore atomic writes and Firestore transactions.
- When a message is sent, the message is persisted to Firestore first; updating `chats.updated_at` in PostgreSQL is a best-effort metadata update that logs a warning on failure rather than failing an already-persisted message.
- Chat existence and membership checks are centralized in `ChatService.assertChatMembership`.

### Folder Structure

```text
src/
  config/
    database.ts            # pg Pool, SSL config for Neon, transaction helper
    env.ts                 # Zod environment validation & private key normalization
    firebase.ts            # Firebase Admin SDK singleton initialization
  modules/
    users/
      user.repository.ts
    chats/
      chat.controller.ts
      chat.repository.ts
      chat.routes.ts
      chat.service.ts
      chat.types.ts
      chat.validation.ts
    messages/
      message.controller.ts
      message.routes.ts
      message.service.ts
      message.types.ts
      message.validation.ts
    read-receipts/
      read-receipt.service.ts
    last-seen/
      last-seen.service.ts
  middleware/
    error.middleware.ts
    not-found.middleware.ts
    validate.middleware.ts
  utils/
    ApiError.ts
    asyncHandler.ts
    firestore.ts
    logger.ts
    response.ts
  app.ts
  server.ts
database/
  migrations/
    001_create_users.sql
    002_create_chats.sql
    003_create_chat_members.sql
  migrate.ts
tests/
  helpers/mockFirestore.ts
  chat.test.ts
  message.test.ts
  read-receipt.test.ts
```

## 3. Technology Stack

- **Runtime & Language:** Node.js (LTS), TypeScript (`strict: true`, `noImplicitAny: true`, `strictNullChecks: true`)
- **HTTP Framework:** Express.js, Helmet, CORS, `express-rate-limit`
- **Validation:** Zod
- **Relational Database:** Neon.tech PostgreSQL via `pg` (parameterized queries only)
- **Message Store:** Firebase Admin SDK (`firebase-admin`) with Cloud Firestore
- **Testing & Quality:** Jest, Supertest, ESLint, Prettier

## 4. PostgreSQL Schema

Managed via SQL migrations in `database/migrations/`:

- **`users`**: `id UUID PK`, `name VARCHAR(255)`, `email VARCHAR(320) UNIQUE`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`. Indexed on `email`.
- **`chats`**: `id UUID PK`, `type VARCHAR(32) DEFAULT 'direct'`, `direct_key VARCHAR(73)`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`.
  - **Duplicate Direct Chat Prevention:** For `type = 'direct'`, `direct_key` stores the canonical sorted pair `min(userAId, userBId) + ':' + max(userAId, userBId)` protected by a partial unique index `uq_chats_direct_key ON chats (direct_key) WHERE type = 'direct'`.
  - Concurrent `POST /chat/create` requests run inside a PostgreSQL transaction using `INSERT ... ON CONFLICT (direct_key) WHERE type = 'direct' DO NOTHING RETURNING id`, guaranteeing at most one direct chat per user pair even under race conditions.
  - Indexed on `updated_at DESC`.
- **`chat_members`**: `id UUID PK`, `chat_id UUID FK -> chats(id) ON DELETE CASCADE`, `user_id UUID FK -> users(id) ON DELETE CASCADE`, `joined_at TIMESTAMPTZ`.
  - Unique constraint `uq_chat_members_chat_user (chat_id, user_id)` and indexes on `user_id` and `chat_id`.

## 5. Firestore Document Structure

### Messages

`chats/{chatId}/messages/{messageId}`

```json
{
  "senderId": "uuid",
  "text": "Hello!",
  "createdAt": "Timestamp (serverTimestamp)",
  "updatedAt": null,
  "deletedAt": null
}
```

### Read Receipts

`chats/{chatId}/messages/{messageId}/readReceipts/{userId}`

```json
{
  "userId": "uuid",
  "readAt": "Timestamp (serverTimestamp)"
}
```

### Last Seen

`chats/{chatId}/lastSeen/{userId}`

```json
{
  "userId": "uuid",
  "lastSeenMessageId": "message-id",
  "lastSeenMessageCreatedAt": "Timestamp",
  "lastSeenAt": "Timestamp (serverTimestamp)"
}
```

### Ordering & Equal Timestamps

`GET /chat/:chatId/messages` queries Firestore with `orderBy('createdAt', 'desc').orderBy(FieldPath.documentId(), 'desc')`, applies `startAfter(cursorDocSnapshot)` when `beforeMessageId` is provided, fetches `limit + 1` documents (never loading full chat history into memory), and reverses the bounded page so responses are returned in ascending chronological order (`createdAt ASC`, secondary `messageId ASC`).

## 6. API Documentation

All successful responses follow `{ "success": true, "data": ... }`. All error responses follow `{ "success": false, "error": { "code": "...", "message": "..." } }`.

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/health` | Service liveness check |
| `POST` | `/chat/create` | Create or retrieve a direct chat between two users |
| `POST` | `/chat/:chatId/message/send` | Send a message to a chat (rate-limited) |
| `GET` | `/chat/:chatId/messages` | Fetch cursor-paginated messages (`limit` default 50, max 100) |
| `POST` | `/chat/:chatId/message/:messageId/read` | Mark another member's message as read (idempotent) |
| `POST` | `/chat/:chatId/lastseen` | Advance a user's last-seen message pointer |
| `GET` | `/user/:userId/chats` | List all chats for a user ordered by latest `updatedAt` |

> **Note on `GET /chat/:chatId/messages` membership check:** Pass the requesting member's UUID via `?userId=<uuid>` or the `x-user-id: <uuid>` header.

## 7. Sample Requests and Responses

### 1. Create or Get Direct Chat

```http
POST /chat/create
Content-Type: application/json

{
  "userAId": "11111111-1111-4111-8111-111111111111",
  "userBId": "22222222-2222-4222-8222-222222222222"
}
```

```json
{
  "success": true,
  "data": {
    "chatId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    "isNew": true
  }
}
```

### 2. Send Message

```http
POST /chat/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/message/send
Content-Type: application/json

{
  "senderId": "11111111-1111-4111-8111-111111111111",
  "text": "Hello!"
}
```

```json
{
  "success": true,
  "data": {
    "messageId": "AbCdEf123456",
    "chatId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    "senderId": "11111111-1111-4111-8111-111111111111",
    "text": "Hello!"
  }
}
```

### 3. Get Messages

```http
GET /chat/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/messages?userId=11111111-1111-4111-8111-111111111111&limit=50
```

```json
{
  "success": true,
  "data": {
    "messages": [
      {
        "messageId": "AbCdEf123456",
        "chatId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        "senderId": "11111111-1111-4111-8111-111111111111",
        "text": "Hello!",
        "createdAt": "2026-01-01T10:00:00.000Z",
        "updatedAt": null,
        "deletedAt": null
      }
    ],
    "pagination": {
      "limit": 50,
      "count": 1,
      "hasMore": false,
      "nextCursor": null
    }
  }
}
```

### 4. Mark Message as Read

```http
POST /chat/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/message/AbCdEf123456/read
Content-Type: application/json

{
  "userId": "22222222-2222-4222-8222-222222222222"
}
```

```json
{
  "success": true,
  "data": {
    "messageId": "AbCdEf123456",
    "userId": "22222222-2222-4222-8222-222222222222",
    "readAt": "2026-01-01T10:01:00.000Z"
  }
}
```

### 5. Update Last Seen

```http
POST /chat/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/lastseen
Content-Type: application/json

{
  "userId": "22222222-2222-4222-8222-222222222222",
  "messageId": "AbCdEf123456"
}
```

```json
{
  "success": true,
  "data": {
    "userId": "22222222-2222-4222-8222-222222222222",
    "lastSeenMessageId": "AbCdEf123456",
    "lastSeenAt": "2026-01-01T10:01:05.000Z"
  }
}
```

### 6. List User Chats

```http
GET /user/11111111-1111-4111-8111-111111111111/chats
```

```json
{
  "success": true,
  "data": [
    {
      "chatId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "type": "direct",
      "memberIds": [
        "11111111-1111-4111-8111-111111111111",
        "22222222-2222-4222-8222-222222222222"
      ],
      "createdAt": "2026-01-01T09:55:00.000Z",
      "updatedAt": "2026-01-01T10:00:00.000Z"
    }
  ]
}
```

## 8. Environment Setup

Copy `.env.example` to `.env` and populate your credentials:

```bash
cp .env.example .env
```

All required variables are validated at startup in `src/config/env.ts`. Escaped `\n` sequences in `FIREBASE_PRIVATE_KEY` are automatically normalized to real newlines.

## 9. Neon.tech Database Setup

1. Create a project in [Neon](https://neon.tech).
2. Copy the pooled or direct PostgreSQL connection string (with `?sslmode=require`).
3. Set `DATABASE_URL` in `.env`.
4. Run SQL migrations (`npm run migrate`).

## 10. Firebase Project & Service Account Setup

1. Create a Firebase project and enable **Cloud Firestore** in Native mode.
2. In **Project Settings -> Service Accounts**, click **Generate new private key**.
3. Copy `project_id`, `client_email`, and `private_key` into `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY` in `.env`.
4. Never commit `.env` or downloaded service account JSON files.

## 11. SQL Migration Instructions

Run all pending SQL migrations in `database/migrations/` (tracked in `schema_migrations`):

```bash
npm run migrate
```

## 12. Local Development Commands

```bash
npm install
npm run dev
```

Code quality commands:

```bash
npm run typecheck
npm run lint
npm run format:check
```

## 13. Build and Production Start

```bash
npm run build
npm start
```

## 14. Testing Instructions

### Automated Unit & API Tests (Mocked Neon & Firestore)

```bash
npm test
```

These tests use Jest and Supertest to verify all 6 endpoints, validation, membership checks, concurrency-safe direct chat creation, equal-timestamp pagination, idempotent read receipts, monotonic last-seen updates, and database/Firestore failure handling.

### Integration Testing Against Real Neon & Firebase Environments

1. Provision a dedicated Neon test branch/database and a separate Firebase test project (or Firestore Emulator).
2. Configure `.env` with the test `DATABASE_URL` and Firebase test service account credentials.
3. Run `npm run migrate` to apply the schema to the Neon test database.
4. Seed two test users in `users` via `psql` or the Neon SQL Editor.
5. Start the server (`npm run dev`) and exercise the 6 endpoints using `curl`, Postman, or HTTP client scripts against `http://localhost:5000`.

## 15. Security Considerations

- **Authentication Limitation (Important):** Per this assignment's API contract, endpoints accept `userId` / `senderId` in request payloads or headers and enforce **chat membership authorization** against PostgreSQL. Accepting a client-supplied `userId` is **not** authentication. In production, the backend must verify cryptographically signed identity tokens (such as Firebase Auth ID tokens or OAuth2/OIDC JWTs) in an authentication middleware and derive the acting `userId` exclusively from the verified token claims.
- Parameterized SQL queries (`$1`, `$2`, ...) are used everywhere to prevent SQL injection.
- `helmet`, explicit `cors` origins, `64kb` JSON body limits, and per-route rate limiting on message sending (`60 req/min`) are enabled.
- Internal stack traces, SQL errors, and credentials are never returned to clients.

## 16. Known Limitations & Future Improvements

- **Authentication:** Add JWT / Firebase Auth middleware to replace client-supplied `userId`/`senderId`.
- **Real-time Delivery:** Add WebSockets / Server-Sent Events or Firebase client listeners backed by strict Firestore Security Rules.
- **Distributed Rate Limiting:** Back `express-rate-limit` with Redis when scaling across multiple Node.js instances.
- **Group Chats & Message Editing/Deletion:** The schema (`chats.type`, `updatedAt`, `deletedAt`) is already prepared for group chats, message edits, and soft deletes.
- **Unread Counts:** Maintain per-user unread counters or compute unread counts asynchronously via a background worker.
