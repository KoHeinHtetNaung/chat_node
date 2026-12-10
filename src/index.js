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
    server.close(() => process.exit(0));
  });
}
