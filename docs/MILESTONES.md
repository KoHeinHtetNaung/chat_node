# Milestones — chat_node

Delivery order for the backend. The product contract lives in [PRD.md](PRD.md); this file tracks what is built, what comes next, and how each stage is known to be done.

Status: `[x]` shipped · `[ ]` open. Shipped: M1–M3 (v1.0.0). Next: M4–M5.

## M1 — Chat relay · shipped

Goal: a client can send a prompt and get a Gemini reply.

- [x] `POST /api/ai/chat` with `{ prompt }` → `{ reply }`
- [x] Persona system instruction with English/Burmese replies
- [x] Model fallback chain, bounded retries, 60 s per attempt, 75 s per request
- [x] Failures normalized to `{ error }` with mapped status codes
- [x] `GET /health`

Exit criteria: prompt validation, empty reply, rate limit, overload, timeout, and missing-key cases each return their mapped status.

## M2 — Device identity and persistence · shipped

Goal: a device's turns survive a restart and stay isolated from other devices.

- [x] `X-Device-Id` canonicalization (trim, 1–128 chars, pattern, case-sensitive)
- [x] SQLite via `node:sqlite`, `CHAT_DB_PATH`, WAL, cascade delete
- [x] Device-scoped chat saves the turn in one transaction and returns saved messages
- [x] Header-less legacy chat still answers and writes nothing

Exit criteria: a saved turn reappears after restart, and a second device cannot see it.

## M3 — Recent chat history API · shipped

Goal: list, reopen, continue, delete, and clear conversations.

- [x] `GET /api/ai/conversations` with `limit` 1–100 and opaque cursor
- [x] `GET /api/ai/conversations/:id`
- [x] `DELETE /api/ai/conversations/:id` and `DELETE /api/ai/conversations`
- [x] Titles from the first prompt, 120-code-point preview, message counts
- [x] Continued chats send at most 10 turns and 8,000 code points of prior text

Exit criteria: pagination visits every conversation exactly once, and cross-device reads return `404`.

## M4 — Hardening · next

Goal: safe to run beyond a local machine.

- [ ] Rate limiting on chat, keyed by device
- [ ] Structured request and error logs with request IDs
- [ ] Schema migrations in place of create-if-not-exists
- [ ] Backup and restore notes for `data/chat.db`

Exit criteria: logs trace one request end to end, and a load test at the agreed concurrency keeps chat p95 inside the request budget.

## M5 — Client integration · next (separate repo)

Goal: the Flutter app uses history instead of in-memory messages.

- [ ] Persist and send `X-Device-Id`
- [ ] Conversation list, open, continue, delete, clear screens
- [ ] Cursor pagination on scroll

Exit criteria: closing and reopening the app restores the device's conversations.

## M6 — Growth · later

Uncommitted candidates, ordered by likely value:

- Streaming replies (SSE)
- Message regenerate and edit
- Conversation search and rename
- Accounts or cross-device sync
- Usage analytics and quotas
