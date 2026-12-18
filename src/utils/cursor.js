const CURSOR_PATTERN = /^[A-Za-z0-9_-]+$/;

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

export function encodeCursor({ updatedAt, id }) {
  return Buffer.from(JSON.stringify({ updatedAt, id }), 'utf8').toString('base64url');
}

export function decodeCursor(token) {
  if (typeof token !== 'string' || token.length === 0 || !CURSOR_PATTERN.test(token)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !isNonEmptyString(parsed.updatedAt) ||
      !isNonEmptyString(parsed.id)
    ) {
      return null;
    }

    return { updatedAt: parsed.updatedAt, id: parsed.id };
  } catch {
    return null;
  }
}
