import 'dotenv/config';
import app from './app.js';

const PORT = Number(process.env.PORT) || 3000;

const server = app.listen(PORT, () => {
  console.log(`AI chat API listening on http://localhost:${PORT}`);

  if (!process.env.GEMINI_API_KEY) {
    console.warn(
      '[warn] GEMINI_API_KEY is not set. /api/ai/chat will return 500 until you add it to .env',
    );
  }
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => {
      try {
        app.locals.closeDatabase?.();
      } catch (error) {
        console.error('[db] Failed to close history database:', error?.message ?? error);
      }
      process.exit(0);
    });
  });
}
