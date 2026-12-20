# chat_node — Product Requirements

`chat_node` is the backend for a Flutter AI chat app (`chat_testing`). It sends prompts to Google Gemini and keeps per-device conversation history in SQLite. The Flutter client owns the UI; this service owns the API, storage, and model resilience.

## Users and goals

- **App user**: chats with a Gemini assistant in English or Burmese, then returns to list, reopen, continue, or delete past conversations.
- **Flutter client**: the only consumer. Calls the JSON API with a client-generated `X-Device-Id`.

Goals:

- Answer prompts reliably when Gemini is slow, rate-limited, or overloaded.
- Persist and paginate history per device with no accounts or tokens.
- Keep legacy header-less chat calls working with no persistence.
- Bound both response time and how much history is sent to Gemini.

Non-goals:

- Accounts, auth, cookies, or cross-device sync.
- Server-rendered UI, streaming, or push notifications.
- History expiry or pruning — data lives until deleted.

## Core concepts

- **Device**: one app installation, identified by `X-Device-Id`. Trimmed, 1–128 chars, `^[A-Za-z0-9._:-]+$`, case-sensitive.
- **Conversation**: a device-owned thread; its title is the first prompt summarized to 80 code points.
- **Turn**: one user prompt plus one assistant reply, saved together in a transaction.

## API

All routes are under `/api/ai`, except health. JSON in, JSON out. Errors use `{ "error": "<message>" }`. CORS allows every origin. Request bodies are capped at 1 MB (`413` if larger, `400` if malformed JSON).

| Method   | Path                        | Purpose                                                      |
| -------- | --------------------------- | ------------------------------------------------------------ |
| `GET`    | `/health`                   | Liveness → `{ "status": "ok" }`                              |
| `POST`   | `/api/ai/chat`              | Send a prompt; optionally persist or continue a conversation |
| `GET`    | `/api/ai/conversations`     | List device conversations, newest first, cursor-paginated    |
| `GET`    | `/api/ai/conversations/:id` | Read one conversation with all messages                      |
| `DELETE` | `/api/ai/conversations/:id` | Delete one conversation (`204`, or `404`)                    |
| `DELETE` | `/api/ai/conversations`     | Clear all device history → `{ "deletedCount": n }`           |

### Chat

`POST /api/ai/chat` takes `{ "prompt": string, "conversationId"?: string }`.

- `prompt` is trimmed and must be non-empty, else `400`.
- An invalid `X-Device-Id` is `400`. Omitting the header is allowed for legacy calls.
- Supplying `conversationId` requires a valid `X-Device-Id` and a non-empty string; the conversation must belong to that device, else `404`.

Two response modes:

- **Legacy (no device header)**: `{ "reply": "<text>" }`; nothing is saved.
- **Device-scoped (valid header)**: the turn is saved and the response is `{ reply, id, timestamp, conversationId, userMessage, assistantMessage }`. Without `conversationId`, a new conversation is created. `id` and `timestamp` belong to the assistant message. Messages are `{ id, conversationId, text, isUser, timestamp }`; timestamps are ISO-8601 and IDs are UUIDs.

### History

All history routes require a valid `X-Device-Id`; missing or invalid is `400`. Every lookup is scoped by device, so another device's conversation appears as `404`.

- **List**: `limit` is an integer 1–100 (default 20); `cursor` is the opaque `nextCursor` from the previous page. Both are `400` when invalid. Response: `{ conversations, nextCursor }`, ordered by `updatedAt` then `id` descending. Each item is `{ id, title, createdAt, updatedAt, messageCount, preview }`, where `preview` is the last message summarized to 120 code points. `nextCursor` is `null` on the final page.
- **Read**: `{ conversation: { id, title, createdAt, updatedAt, messages } }` with messages in insertion order.

## Model behavior

- **System instruction**: the assistant is the personal assistant for Hein Htet Naung (Zeno), answers only from the embedded profile, and replies in English or Burmese to match the user.
- **Context window**: a continued conversation sends at most the 10 most recent complete turns and at most 8,000 Unicode code points of prior text, dropping the oldest whole turns first. Prior turns map to Gemini `user`/`model` contents; a fresh chat sends the bare prompt string.
- **Resilience**: models are tried in order — `GEMINI_MODEL` (default `gemini-3.8-flash`) then `GEMINI_FALLBACK_MODELS` (default `gemini-3.6-flash,gemini-3.5-flash-lite`). Transient failures (overload, quota, timeout) move to the next model and retry the chain after backoff; non-retryable failures abort immediately. One attempt times out at 60 s, and the whole request has a 75 s budget. An empty reply is `502`.

## Failure contract

The client always gets `{ "error": "<human-readable message>" }` with a stable status:

- `400` validation, `404` unknown route or conversation, `413` oversized body.
- `429` Gemini rate limit, `502` upstream failure or empty reply, `503` model overloaded with `Retry-After: 5`, `504` Gemini timeout, `500` missing API key or internal error.

## Runtime and configuration

- Node `>=22.13.0`, ESM, `npm`, tests via `npm run test` (`node --test`).
- Storage: built-in `node:sqlite`, `CHAT_DB_PATH` (default `data/chat.db`, `:memory:` supported), foreign keys on, WAL for file databases, deleting a conversation cascades to its messages.
- Env: `GEMINI_API_KEY` (required for chat), `PORT` (default 3000), `GEMINI_MODEL`, `GEMINI_FALLBACK_MODELS`, `GEMINI_TIMEOUT_MS`, `GEMINI_TOTAL_BUDGET_MS`, `GEMINI_MAX_RETRIES` (clamped 1–3, default 1).

## Acceptance

- A header-less chat returns only `reply` and writes nothing.
- A device chat creates or continues a conversation, returns saved message records, and appears in the list with title and preview.
- Continuing a conversation passes only the bounded recent turns to Gemini.
- List pagination walks every conversation exactly once with no duplicates or gaps.
- A device can never read, continue, or delete another device's conversation.
- When Gemini fails or is overloaded, the client receives the mapped status and error shape within the request budget.
