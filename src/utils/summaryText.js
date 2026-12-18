export function normalizeText(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

/**
 * Truncates to a maximum number of Unicode code points, counting the `...`
 * suffix against the limit.
 */
export function truncateCodePoints(text, maxLength) {
  const characters = Array.from(text);
  if (characters.length <= maxLength) return text;

  const prefix = characters
    .slice(0, Math.max(0, maxLength - 3))
    .join('')
    .trimEnd();

  return `${prefix}...`;
}

export function summarizeText(text, maxLength) {
  return truncateCodePoints(normalizeText(text), maxLength);
}
