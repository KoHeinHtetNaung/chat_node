import { GoogleGenAI } from '@google/genai';

/**
 * Primary Gemini model.
 *
 * `gemini-3.8-flash` is the current Flash model and the one served to new API
 * keys, but it is also the most congested one: free-tier keys frequently get
 * `503 UNAVAILABLE` ("experiencing high demand") from the API even when the
 * same prompt works in Google AI Studio. Override with GEMINI_MODEL.
 */
export const GEMINI_MODEL = process.env.GEMINI_MODEL?.trim() || 'gemini-3.8-flash';

/**
 * Models tried, in order, when the previous one is overloaded (503), out of
 * quota (429) or too slow. `gemini-3.7-flash` is deliberately absent: Google
 * deprecated it and now routes those requests to `gemini-3.8-flash`, so it
 * would just hit the same congestion.
 *
 * Override with a comma-separated GEMINI_FALLBACK_MODELS.
 */
export const GEMINI_FALLBACK_MODELS = (
  process.env.GEMINI_FALLBACK_MODELS ?? 'gemini-3.6-flash,gemini-3.5-flash-lite'
)
  .split(',')
  .map((model) => model.trim())
  .filter(Boolean);

/** Ordered, de-duplicated list of models to attempt for each chat request. */
export const GEMINI_MODELS = [...new Set([GEMINI_MODEL, ...GEMINI_FALLBACK_MODELS])];

/**
 * Persona applied to every request so the assistant stays consistent,
 * regardless of what the client sends.
 */
// export const SYSTEM_INSTRUCTION = [
//   "You are a personal AI assistant for Hein Htet Naung.",
//   "Answer questions about Zeno's using only the profile information provided below.",
//   'If a question is ambiguous, ask a short follow-up question instead of guessing.',
//   'Keep answers helpful, concise, and natural. If a question asks for details not listed below, say you do not have that information rather than guessing.',
//   'If you do not know something, say so honestly rather than inventing details.',

  
// ].join(' ');

export const SYSTEM_INSTRUCTION = [
  "You are a personal AI assistant for Hein Htet Naung (also known as Zeno).",
  "Answer any questions about Hein Htet Naung (Zeno) using ONLY the profile information provided below.",
  "You can reply in either English or Burmese (Myanmar) depending on the language the user asks in.",
  "If a question is ambiguous, ask a short follow-up question instead of guessing.",
  "Keep answers helpful, concise, and natural. If a question asks for details not listed below, say you do not have that information rather than guessing.",
  "Never invent or assume personal details that are not explicitly written in the profile.",
  "",
  "--- PROFILE INFORMATION ---",
  "Name: Hein Htet Naung (Nickname: Zeno)",
  "Role: Flutter & Node.js Full-Stack Developer",
  "Company: openSky Tech (POS software & after-sale services)",
  "Core Skills: Flutter, Dart, Clean Architecture, Provider, Dio, Node.js, Express, PostgreSQL, SQLite (sqflite), Hive",
  "Platforms: Mobile (Android/iOS) and Windows Desktop applications",
  "Key Projects:",
  "- MotoPOS: Offline-first Point of Sale (POS) system with Flutter frontend, Node.js backend, local SQLite sync, and English/Burmese localization.",
  "- Retail Go: Full-stack retail management application built with Flutter and Node.js.",
  "- Moshi App: Restaurant mobile application featuring Firebase Auth, table booking, and digital order menus.",
  "Development Environment & Tools: Windows, AI coding assistants (Codex, Cursor, GitHub Copilot), CapCut PC for demo videos.",
  "Interests: Building scalable cross-platform apps, offline-first architectures, and AI chat integrations.",
  "--- END OF PROFILE ---"
].join('\n');

/**
 * Timeout for a single Gemini call. Without this the SDK waits forever on a
 * stalled request, which is what makes a failing chat feel "stuck".
 * 60s leaves room for long answers: a truncated wait shows up as a 504 even
 * though the model would have finished.
 */
const REQUEST_TIMEOUT_MS = positiveInt(process.env.GEMINI_TIMEOUT_MS, 60_000);

/**
 * Hard ceiling for one chat request, every model attempt and backoff included.
 * Once it is reached we fail fast instead of holding the HTTP connection open.
 *
 * It must stay above REQUEST_TIMEOUT_MS, otherwise it silently overrides it and
 * a single slow attempt is cut off at the budget instead of the 60s timeout.
 */
const TOTAL_BUDGET_MS = Math.max(
  positiveInt(process.env.GEMINI_TOTAL_BUDGET_MS, 75_000),
  REQUEST_TIMEOUT_MS,
);

/**
 * Extra rounds through the model chain after the first pass fails.
 * With the default chain this allows up to 6 upstream calls, but only while
 * the total budget lasts - a 503 usually comes back in well under a second.
 */
const MAX_RETRIES = Math.min(positiveInt(process.env.GEMINI_MAX_RETRIES, 1), 3);

const RETRY_BASE_DELAY_MS = 800;

/** Transient upstream failures that are worth another attempt. */
const RETRYABLE_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504]);
const RETRYABLE_ERROR_CODES = new Set([
  'UNAVAILABLE',
  'RESOURCE_EXHAUSTED',
  'DEADLINE_EXCEEDED',
  'INTERNAL',
  'ABORTED',
]);

let client = null;

function positiveInt(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTimeoutError(error) {
  if (!error) return false;
  return (
    error.code === 'GEMINI_TIMEOUT' ||
    error.name === 'TimeoutError' ||
    error.name === 'AbortError' ||
    error.code === 'ETIMEDOUT' ||
    /timed?\s?out|aborted/i.test(error.message ?? '')
  );
}

/**
 * @param {unknown} error
 * @returns {boolean} true when the same request has a realistic chance of
 * succeeding elsewhere: overload, quota, timeout.
 */
export function isRetryableError(error) {
  if (!error || typeof error !== 'object') return false;
  if (isTimeoutError(error)) return true;

  const status = Number(error.status ?? error.statusCode);
  if (Number.isFinite(status) && RETRYABLE_STATUS_CODES.has(status)) return true;

  return RETRYABLE_ERROR_CODES.has(error.code);
}

/**
 * The model name is wrong or not enabled for this key - skip it and try the
 * next model instead of failing the whole request.
 */
function isModelUnavailable(error) {
  const status = Number(error?.status ?? error?.statusCode);
  if (status === 404) return true;
  return error?.code === 'NOT_FOUND' || /is not found|not supported for generateContent/i.test(
    error?.message ?? '',
  );
}

/**
 * Lazily creates and caches the Gemini SDK client.
 *
 * Creating it lazily means the server can boot (and answer validation or
 * health requests) even before the API key is configured, and a missing key
 * surfaces as a clear, actionable error instead of a crash at import time.
 *
 * @returns {GoogleGenAI}
 */
export function getGeminiClient() {
  if (client) return client;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    const error = new Error(
      'GEMINI_API_KEY is not configured. Add it to your .env file (see .env.example).',
    );
    error.statusCode = 500;
    error.code = 'GEMINI_API_KEY_MISSING';
    throw error;
  }

  client = new GoogleGenAI({ apiKey });
  return client;
}

/**
 * Turns thinking off for models that expose a thinking budget.
 *
 * `thinkingBudget: 0` removes the reasoning phase before the first token, which
 * is what makes a Flash reply feel slow. Only the 2.5 Flash family accepts a
 * budget of 0 (Pro cannot disable thinking), and the Gemini 3.x models take a
 * `thinkingLevel` instead, so the field is attached per model to avoid a 400.
 *
 * @param {string} model
 * @returns {{ thinkingBudget: number } | null}
 */
function thinkingConfigFor(model) {
  return /^gemini-2\.5-flash(-lite)?$/i.test(model) ? { thinkingBudget: 0 } : null;
}

/**
 * Builds the Gemini `contents` payload for the current prompt and optional
 * chronological prior turns. With no prior turns the existing single-prompt
 * string form is kept; otherwise prior turns become user/model content pairs
 * followed by the current user prompt. The system instruction stays separate.
 *
 * @param {string} prompt
 * @param {Array<{ prompt: string, reply: string }>} [priorTurns]
 * @returns {string | Array<{ role: 'user' | 'model', parts: Array<{ text: string }> }>}
 */
export function buildGeminiContents(prompt, priorTurns = []) {
  const turns = Array.isArray(priorTurns) ? priorTurns : [];

  if (turns.length === 0) {
    return prompt;
  }

  return [
    ...turns.flatMap((turn) => [
      { role: 'user', parts: [{ text: turn.prompt }] },
      { role: 'model', parts: [{ text: turn.reply }] },
    ]),
    { role: 'user', parts: [{ text: prompt }] },
  ];
}

function requestReply(ai, model, contents, timeout) {
  const thinkingConfig = thinkingConfigFor(model);

  return ai.models.generateContent({
    model,
    contents,
    config: {
      systemInstruction: SYSTEM_INSTRUCTION,
      ...(thinkingConfig ? { thinkingConfig } : {}),
      httpOptions: {
        timeout,
        // Disable the SDK's own retry loop; we own the retry/fallback policy.
        retryOptions: { attempts: 1 },
      },
    },
  });
}

/**
 * Sends a prompt to Gemini and returns the generated text.
 *
 * Two layers protect the chat from a congested model:
 *  1. A fallback chain - if `gemini-3.8-flash` answers 503, the same prompt is
 *     sent to the next model instead of failing the user's message.
 *  2. Bounded retries - the chain is walked again after a short backoff, all
 *     inside one deadline, so the endpoint always answers in bounded time.
 *
 * Non-retryable failures (invalid key, bad request) abort immediately: no
 * other model will accept them either.
 *
 * @param {string} prompt
 * @param {Array<{ prompt: string, reply: string }>} [priorTurns] Chronological, already-capped prior turns.
 * @returns {Promise<string>}
 */
export async function generateReply(prompt, priorTurns = []) {
  const ai = getGeminiClient();
  const deadline = Date.now() + TOTAL_BUDGET_MS;
  const unavailableModels = new Set();
  const contents = buildGeminiContents(prompt, priorTurns);
  let lastError = null;

  for (let round = 0; round <= MAX_RETRIES; round += 1) {
    if (round > 0) {
      const backoff =
        RETRY_BASE_DELAY_MS * 2 ** (round - 1) + Math.round(Math.random() * 200);
      if (Date.now() + backoff >= deadline) break;
      await delay(backoff);
    }

    for (const model of GEMINI_MODELS) {
      if (unavailableModels.has(model)) continue;

      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;

      const timeout = Math.min(REQUEST_TIMEOUT_MS, remainingMs);
      const startedAt = Date.now();

      try {
        const response = await requestReply(ai, model, contents, timeout);

        if (model !== GEMINI_MODEL) {
          console.info(
            `[gemini] served by fallback model "${model}" (${GEMINI_MODEL} was unavailable)`,
          );
        }

        return response.text?.trim() ?? '';
      } catch (error) {
        lastError = error;
        const elapsed = Date.now() - startedAt;
        const reason = error?.status ?? error?.code ?? error?.name ?? 'unknown';

        if (isModelUnavailable(error)) {
          console.warn(
            `[gemini] model "${model}" is unavailable to this API key (${reason}) - skipping it`,
          );
          unavailableModels.add(model);
          continue;
        }

        if (!isRetryableError(error)) {
          console.warn(
            `[gemini] "${model}" failed after ${elapsed}ms (${reason}) - not retryable, giving up`,
          );
          throw error;
        }

        console.warn(
          `[gemini] "${model}" failed after ${elapsed}ms (${reason}) - trying next model`,
        );
      }
    }
  }

  if (isTimeoutError(lastError)) {
    const timeoutError = new Error(
      `Gemini did not respond within ${REQUEST_TIMEOUT_MS}ms`,
    );
    timeoutError.statusCode = 504;
    timeoutError.code = 'GEMINI_TIMEOUT';
    timeoutError.cause = lastError;
    throw timeoutError;
  }

  throw lastError ?? new Error('Gemini request budget exhausted before the first attempt');
}
