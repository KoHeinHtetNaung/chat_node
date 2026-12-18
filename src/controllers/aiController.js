import { canonicalizeDeviceId } from '../utils/deviceId.js';
import { MAX_HISTORY_TURNS, selectPriorTurns } from '../services/geminiContext.js';

function createEmptyReplyError() {
  const error = new Error('Gemini returned an empty response');
  error.statusCode = 502;
  error.code = 'GEMINI_EMPTY_RESPONSE';
  return error;
}

function buildPersistedResponse({ conversation, userMessage, assistantMessage }) {
  return {
    reply: assistantMessage.text,
    id: assistantMessage.id,
    timestamp: assistantMessage.timestamp,
    conversationId: conversation.id,
    userMessage,
    assistantMessage,
  };
}

/**
 * POST /api/ai/chat
 *
 * Legacy body: { "prompt": "user message" } -> { "reply": "AI response" }.
 * With a valid X-Device-Id header, the turn is persisted and the response
 * also carries the conversation ID and saved messages. Supplying a
 * conversationId continues an existing device-owned conversation with
 * bounded recent prior turns passed to Gemini as context.
 */
export function createChatHandler({ generateReply, historyRepository }) {
  return async function chat(req, res, next) {
    const rawPrompt = req.body?.prompt;
    if (typeof rawPrompt !== 'string' || rawPrompt.trim().length === 0) {
      return res.status(400).json({
        error: 'Prompt is required and must be a non-empty string',
      });
    }
    const prompt = rawPrompt.trim();

    const deviceResult = canonicalizeDeviceId(req.get('X-Device-Id'));
    if (deviceResult.status === 'invalid') {
      return res.status(400).json({ error: 'X-Device-Id header is invalid' });
    }
    const deviceId = deviceResult.status === 'valid' ? deviceResult.deviceId : null;

    const rawConversationId = req.body?.conversationId;
    let conversationId = null;

    if (rawConversationId !== undefined) {
      if (!deviceId) {
        return res.status(400).json({ error: 'X-Device-Id header is required' });
      }

      if (typeof rawConversationId !== 'string' || rawConversationId.trim().length === 0) {
        return res.status(400).json({
          error: 'conversationId must be a non-empty string when provided',
        });
      }

      conversationId = rawConversationId.trim();
    }

    const startedAt = new Date().toISOString();

    try {
      let priorTurns = [];

      if (deviceId && conversationId) {
        const owned = historyRepository.conversationExists({ deviceId, conversationId });
        if (!owned) {
          return res.status(404).json({ error: 'Conversation not found' });
        }

        const recentTurns = historyRepository.getRecentTurns({
          deviceId,
          conversationId,
          maxTurns: MAX_HISTORY_TURNS,
        });
        priorTurns = selectPriorTurns(recentTurns);
      }

      const rawReply = await generateReply(prompt, priorTurns);
      const assistantText = typeof rawReply === 'string' ? rawReply.trim() : '';

      if (!assistantText) {
        throw createEmptyReplyError();
      }

      if (!deviceId) {
        return res.status(200).json({ reply: assistantText });
      }

      const completedAt = new Date().toISOString();
      let saved;

      try {
        saved = historyRepository.saveTurn({
          deviceId,
          conversationId,
          prompt,
          reply: assistantText,
          startedAt,
          completedAt,
        });
      } catch (error) {
        if (error?.code === 'CONVERSATION_NOT_FOUND') {
          return res.status(404).json({ error: 'Conversation not found' });
        }
        throw error;
      }

      return res.status(200).json(buildPersistedResponse(saved));
    } catch (error) {
      return next(error);
    }
  };
}
