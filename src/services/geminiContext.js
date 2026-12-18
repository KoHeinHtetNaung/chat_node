export const MAX_HISTORY_TURNS = 10;
export const MAX_HISTORY_CHARS = 8000;

function codePointLength(text) {
  return Array.from(text).length;
}

/**
 * Selects a contiguous suffix of whole turns that fits the context budget.
 * `turns` is chronological; the returned array is chronological as well.
 */
export function selectPriorTurns(
  turns,
  { maxTurns = MAX_HISTORY_TURNS, maxChars = MAX_HISTORY_CHARS } = {},
) {
  if (!Array.isArray(turns) || turns.length === 0 || maxTurns <= 0) return [];

  const recentTurns = turns.slice(-maxTurns);
  const selected = [];
  let totalCharacters = 0;

  for (let index = recentTurns.length - 1; index >= 0; index -= 1) {
    const turn = recentTurns[index];
    const turnCharacters = codePointLength(turn.prompt) + codePointLength(turn.reply);

    if (totalCharacters + turnCharacters > maxChars) break;

    selected.push(turn);
    totalCharacters += turnCharacters;
  }

  return selected.reverse();
}
