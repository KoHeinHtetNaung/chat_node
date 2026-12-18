import express from 'express';
import cors from 'cors';
import { createAiRouter } from './routes/aiRoutes.js';
import { errorHandler, notFoundHandler } from './middlewares/errorHandler.js';

/**
 * Builds the Express app with injectable reply generation and history
 * storage so tests can run the real HTTP surface against a temporary SQLite
 * database and a fake generator.
 */
export function createApp({ generateReply, historyRepository }) {
  const app = express();

  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  app.use('/api/ai', createAiRouter({ generateReply, historyRepository }));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
