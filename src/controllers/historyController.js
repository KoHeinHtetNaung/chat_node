import { canonicalizeDeviceId } from '../utils/deviceId.js';
import { decodeCursor, encodeCursor } from '../utils/cursor.js';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

function getDeviceId(req, res) {
  const result = canonicalizeDeviceId(req.get('X-Device-Id'));

  if (result.status === 'missing') {
    res.status(400).json({ error: 'X-Device-Id header is required' });
    return null;
  }

  if (result.status === 'invalid') {
    res.status(400).json({ error: 'X-Device-Id header is invalid' });
    return null;
  }

  return result.deviceId;
}

function parseLimit(rawLimit) {
  if (rawLimit === undefined) {
    return { valid: true, limit: DEFAULT_LIMIT };
  }

  if (typeof rawLimit !== 'string' || !/^\d+$/.test(rawLimit)) {
    return { valid: false, limit: null };
  }

  const limit = Number(rawLimit);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return { valid: false, limit: null };
  }

  return { valid: true, limit };
}

function parseCursor(rawCursor) {
  if (rawCursor === undefined) {
    return { valid: true, before: null };
  }

  if (typeof rawCursor !== 'string' || rawCursor.length === 0) {
    return { valid: false, before: null };
  }

  const before = decodeCursor(rawCursor);
  return before ? { valid: true, before } : { valid: false, before: null };
}

export function createHistoryController(historyRepository) {
  return {
    listConversations(req, res, next) {
      const deviceId = getDeviceId(req, res);
      if (!deviceId) return undefined;

      const limitResult = parseLimit(req.query.limit);
      if (!limitResult.valid) {
        return res
          .status(400)
          .json({ error: 'limit must be an integer between 1 and 100' });
      }

      const cursorResult = parseCursor(req.query.cursor);
      if (!cursorResult.valid) {
        return res.status(400).json({ error: 'Invalid cursor' });
      }

      try {
        const { items, hasMore } = historyRepository.listConversations({
          deviceId,
          limit: limitResult.limit,
          before: cursorResult.before,
        });

        const lastItem = items[items.length - 1];
        const nextCursor =
          hasMore && lastItem
            ? encodeCursor({ updatedAt: lastItem.updatedAt, id: lastItem.id })
            : null;

        return res.status(200).json({ conversations: items, nextCursor });
      } catch (error) {
        return next(error);
      }
    },

    getConversation(req, res, next) {
      const deviceId = getDeviceId(req, res);
      if (!deviceId) return undefined;

      try {
        const conversation = historyRepository.getConversation({
          deviceId,
          conversationId: req.params.id,
        });

        if (!conversation) {
          return res.status(404).json({ error: 'Conversation not found' });
        }

        return res.status(200).json({ conversation });
      } catch (error) {
        return next(error);
      }
    },

    deleteConversation(req, res, next) {
      const deviceId = getDeviceId(req, res);
      if (!deviceId) return undefined;

      try {
        const deleted = historyRepository.deleteConversation({
          deviceId,
          conversationId: req.params.id,
        });

        if (!deleted) {
          return res.status(404).json({ error: 'Conversation not found' });
        }

        return res.status(204).end();
      } catch (error) {
        return next(error);
      }
    },

    clearHistory(req, res, next) {
      const deviceId = getDeviceId(req, res);
      if (!deviceId) return undefined;

      try {
        const deletedCount = historyRepository.deleteAllConversations({ deviceId });
        return res.status(200).json({ deletedCount });
      } catch (error) {
        return next(error);
      }
    },
  };
}
