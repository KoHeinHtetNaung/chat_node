# AGENTS.md

Express 5 backend for the Flutter client (`../chat_testing`). Sends prompts to
Google Gemini and stores device-scoped conversation history in SQLite. Product
contract: [docs/PRD.md](./docs/PRD.md); delivery status:
[docs/MILESTONES.md](./docs/MILESTONES.md).

## Commands

| Task        | Command       |
| ----------- | ------------- |
| Install     | `npm install` |
| Dev (watch) | `npm run dev` |
| Start       | `npm start`   |
| Test        | `npm test`    |

- Node `>=22.13.0`, ESM, `npm` (`package-lock.json`).
- Copy `.env.example` to `.env` and set `GEMINI_API_KEY`; chat returns `500`
  without it. DB path is `CHAT_DB_PATH` (default `data/chat.db`, `:memory:`
  supported).
- `npm test` is `node --test`. Pre-commit runs `npx lint-staged` (Prettier via
  `.prettierrc` + `.lintstagedrc`) then `npm run test`.

## Where the code lives

```
src/
  index.js                 listen on PORT, close DB on SIGINT/SIGTERM
  app.js                   real wiring: env, SQLite repository, generateReply
  appFactory.js            createApp({ generateReply, historyRepository }) — test seam
  routes/aiRoutes.js       /api/ai routes
  controllers/             aiController (chat), historyController (conversations)
  config/gemini.js         persona, model chain, retries, buildGeminiContents
  services/geminiContext.js  prior-Turn cap (10 turns / 8,000 code points)
  repositories/historyRepository.js  SQLite queries + saveTurn transaction
  db/database.js           schema, WAL, foreign keys, busy timeout
  utils/                   deviceId, cursor, summaryText
  middlewares/errorHandler.js  maps any failure to { error }
test/                      node --test: HTTP via createApp + temp SQLite + fake generator
```

## API contract

- `GET /health` → `{ "status": "ok" }`.
- `POST /api/ai/chat` takes `{ prompt, conversationId? }`.
  - No `X-Device-Id`: legacy `{ reply }`, nothing saved.
  - Valid `X-Device-Id`: saves the Turn and returns
    `{ reply, id, timestamp, conversationId, userMessage, assistantMessage }`.
  - With `conversationId`: the Conversation must belong to that Device; capped
    prior Turns are passed to Gemini.
- History, all requiring a valid `X-Device-Id` and scoped by it:
  `GET /api/ai/conversations?limit&cursor` (newest first by `updatedAt`, `id`
  DESC; `limit` 1–100, default 20), `GET /api/ai/conversations/:id`,
  `DELETE /api/ai/conversations/:id`, `DELETE /api/ai/conversations`.
- Device ID: trimmed, 1–128 chars, `^[A-Za-z0-9._:-]+$`, case-sensitive.
  Missing/invalid is `400` on history routes; invalid is `400` on chat.
- Errors are always `{ "error": "<message>" }`; `503` sets `Retry-After: 5`.
  Mapping lives in `middlewares/errorHandler.js`. Body limit 1 MB; CORS allows
  every origin.

## Conventions

- Controllers validate and format; SQL lives only in `historyRepository`.
- `generateReply(prompt, priorTurns)` returns trimmed text or throws; an empty
  reply becomes `502` in `aiController`.
- Use `summarizeText` (whitespace-collapsed, code-point safe) for titles (80)
  and previews (120).
- Tests inject `generateReply` and `historyRepository` through `createApp`; no
  network or Gemini SDK calls. Keep them that way.
- Never log prompt or reply content.

## Agent skills

- Issue tracker: GitHub Issues for `KoHeinHtetNaung/chat_node` via `gh`. See
  `docs/agents/issue-tracker.md`.
- Triage labels: `docs/agents/triage-labels.md`.
- Domain docs: `GLOSSARY.md` + `docs/adr/` when present. See
  `docs/agents/domain.md`.
