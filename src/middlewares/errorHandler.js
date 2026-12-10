/**
 * Centralized error handling.
 *
 * Every failure in the app (validation, Express body parsing, Gemini SDK
 * errors, rate limits) ends up here so the Flutter client always receives a
 * predictable JSON shape: { "error": "human readable message" }.
 */

const RATE_LIMIT_CODES = new Set(['RESOURCE_EXHAUSTED', 'rateLimitExceeded']);

function isRateLimitError(error) {
  return (
    error.status === 429 ||
    error.statusCode === 429 ||
    RATE_LIMIT_CODES.has(error.code) ||
    /rate limit|quota|resource_exhausted/i.test(error.message ?? '')
  );
}

/**
 * Maps any thrown value to a safe status code and client-facing message.
 * Internal details stay in the server logs.
 */
function normalizeError(error) {
  // Malformed JSON body (thrown by express.json)
  if (error.type === 'entity.parse.failed') {
    return { status: 400, message: 'Request body must be valid JSON' };
  }

  if (error.type === 'entity.too.large') {
    return { status: 413, message: 'Request body is too large' };
  }

  if (error.code === 'GEMINI_API_KEY_MISSING') {
    return { status: 500, message: 'AI service is not configured on the server' };
  }

  if (isRateLimitError(error)) {
    return {
      status: 429,
      message: 'AI service rate limit reached. Please try again shortly.',
    };
  }

  if (error.code === 'GEMINI_EMPTY_RESPONSE') {
    return { status: 502, message: 'AI service returned an empty response. Please try again.' };
  }

  // We gave up waiting (per-attempt timeout or the total request budget ran out).
  if (error.code === 'GEMINI_TIMEOUT') {
    return {
      status: 504,
      message: 'The AI service took too long to respond. Please try again.',
    };
  }

  const upstreamStatus = Number(error.status ?? error.statusCode);

  // Gemini is overloaded (`503 UNAVAILABLE`): temporary, the client should retry.
  // This is a 503, not a 502 - the model is unavailable, our server is fine.
  if (upstreamStatus === 503) {
    return {
      status: 503,
      message: 'The AI model is temporarily overloaded. Please try again in a few seconds.',
      retryAfter: '5',
    };
  }

  // Any other Gemini SDK failure (ApiError) carries the upstream HTTP status.
  // We surface it as a 502: our server is healthy, the upstream dependency is not.
  if (Number.isFinite(upstreamStatus) && upstreamStatus >= 400) {
    return {
      status: 502,
      message: 'The AI service failed to process the request. Please try again.',
    };
  }

  return { status: 500, message: 'Internal server error' };
}

export function notFoundHandler(req, res) {
  res.status(404).json({
    error: `Route not found: ${req.method} ${req.originalUrl}`,
  });
}

// eslint-disable-next-line no-unused-vars -- Express identifies error handlers by arity (4 args)
export function errorHandler(error, req, res, next) {
  if (res.headersSent) {
    return next(error);
  }

  const { status, message, retryAfter } = normalizeError(error);

  if (retryAfter) {
    res.set('Retry-After', retryAfter);
  }

  if (status >= 500) {
    console.error(
      `[error] ${req.method} ${req.originalUrl} -> ${status}:`,
      error?.name ?? 'Error',
      error?.message ?? error,
    );
  } else {
    console.warn(`[warn] ${req.method} ${req.originalUrl} -> ${status}:`, message);
  }

  return res.status(status).json({ error: message });
}
