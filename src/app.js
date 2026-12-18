import { configDotenv } from 'dotenv';
import { createApp } from './appFactory.js';
import { generateReply } from './config/gemini.js';
import { createHistoryRepository } from './repositories/historyRepository.js';
import { resolveDatabasePath } from './db/database.js';

configDotenv({ path: '.env' });

const dbPath = resolveDatabasePath(process.env.CHAT_DB_PATH);
let historyRepository;

try {
  historyRepository = createHistoryRepository({ dbPath });
} catch (error) {
  console.error(
    `[db] Failed to open history database at "${dbPath}":`,
    error?.message ?? error,
  );
  throw error;
}

const app = createApp({ generateReply, historyRepository });

app.locals.closeDatabase = () => historyRepository.close();

export default app;
