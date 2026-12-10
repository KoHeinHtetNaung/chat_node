import { generateReply } from '../config/gemini.js';

/**
 * POST /api/ai/chat
 *
 * Body: { "prompt": "user message" }
 * 200:  { "reply": "AI response" }
 * 400:  { "error": "Prompt is required and must be a non-empty string" }
 */
export async function chat(req, res, next) {
  const prompt = req.body?.prompt;

  if (typeof prompt !== 'string' || prompt.trim().length === 0) {
    return res.status(400).json({
      error: 'Prompt is required and must be a non-empty string',
    });
  }

  try {
    const reply = await generateReply(prompt.trim());

    if (!reply) {
      const error = new Error('Gemini returned an empty response');
      error.statusCode = 502;
      error.code = 'GEMINI_EMPTY_RESPONSE';
      throw error;
    }

    return res.status(200).json({ reply });
  } catch (error) {
    return next(error);
  }
}
