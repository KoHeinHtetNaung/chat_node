import { Router } from 'express';
import { createChatHandler } from '../controllers/aiController.js';
import { createHistoryController } from '../controllers/historyController.js';

export function createAiRouter({ generateReply, historyRepository }) {
  const router = Router();
  const chat = createChatHandler({ generateReply, historyRepository });
  const history = createHistoryController(historyRepository);

  router.post('/chat', chat);
  router.get('/conversations', history.listConversations);
  router.get('/conversations/:id', history.getConversation);
  router.delete('/conversations', history.clearHistory);
  router.delete('/conversations/:id', history.deleteConversation);

  return router;
}
