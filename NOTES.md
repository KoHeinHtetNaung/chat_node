# NOTES

Raw notes on chat_node, the Flutter client, and the "Recent Chat History" feature. The published spec lives in issue #1.

## The service

- `chat_node` is the Express 5 backend for a Flutter AI chat app (`chat_testing`, a sibling directory).
- It is ESM (`"type": "module"`), uses `npm`, and tests run with `node --test` (see `test/`).
- Surface: `GET /health`, `POST /api/ai/chat`, and device-scoped history under `/api/ai/conversations`.
- `POST /api/ai/chat` accepts `{ "prompt": "<non-empty string>" }` and optional `conversationId`. Legacy header-less calls return `{ "reply": "<text>" }` and persist nothing; requests with a valid `X-Device-Id` persist the turn and return saved message records, `conversationId`, and top-level `id`/`timestamp`.
- The service is explicitly public, token-less, and cookie-less. CORS reflects every origin.
- There are no user accounts; conversations are scoped by a client-generated `X-Device-Id` header.
- Errors are normalized to `{ "error": "<human readable message>" }`, with `503` including `Retry-After: 5`.
- Gemini generation lives in `src/config/gemini.js`; `generateReply(prompt, priorTurns)` sends the current prompt plus capped prior turns for continued conversations.

## The Flutter client

- Base URL defaults to `http://localhost:3000/api/ai/`; the only call is `POST chat` with `{ "prompt": ... }`.
- `ChatMessageModel` fields: `id` (String), `text` (String), `isUser` (bool), `timestamp` (DateTime).
- The client already honours optional `id` and `timestamp` fields on the chat response, with ISO-8601 timestamps parseable by `DateTime.tryParse`; otherwise it generates local values.
- The chat page currently keeps messages in memory only. There is no conversation/session/thread concept in the client yet.
- The Flutter project is separate from this repo; the requested work is in `chat_node` only unless stated otherwise.

## Runtime and storage facts

- Local runtime: Node `v24.19.0`, npm `12.0.2`; `package.json` now declares Node `>=22.13.0` for unflagged `node:sqlite`.
- `.env` currently contains only Gemini and `PORT` settings.
- No SQLite, Postgres, ORM, or file-storage dependency is installed.
- Store: Node's built-in `node:sqlite` (`DatabaseSync`) via `CHAT_DB_PATH` (default `data/chat.db`, `:memory:` supported), requiring Node `>=22.13.0`.

## Published spec

- Recent Chat History backend persistence spec: https://github.com/KoHeinHtetNaung/chat_node/issues/1 (issue #1, labelled `ready-for-agent`).
- Amended to include bounded Gemini context for continued conversations, explicit `X-Device-Id` canonicalization rules, and verified `limit`/`cursor` pagination on the conversation list endpoint.

## Terms

- **Recent Chat History**: a device's conversations ordered by most recent activity, with list, read, continue, delete, and clear support.
- **Conversation**: a device-owned thread of turns; each turn is one user prompt plus the assistant reply. A conversation's title comes from its first prompt.
- **Device**: one app installation, identified by a client-generated opaque `X-Device-Id` header value. No accounts or authentication. Trimmed, 1–128 chars matching `^[A-Za-z0-9._:-]+$`, case-sensitive.
- **Context window**: for continued conversations, up to the 10 most recent complete prior turns and at most 8,000 Unicode code points of prior text, dropping the oldest whole turns first; mapped to Gemini `user`/`model` contents.
- **Retention**: no automatic expiry or pruning; history stays until explicitly deleted.
- **List pagination**: `GET /api/ai/conversations` with optional `limit` 1–100 (default 20) and opaque `cursor`, returning `conversations` and `nextCursor`.
- **Seams**: primary tests go through the HTTP app factory with a fake reply generator and a real temporary SQLite repository; two pure-helper unit tests cover device-ID canonicalization and Gemini contents assembly.
