import express from 'express';
import cors from 'cors';
import aiRoutes from './routes/aiRoutes.js';
import { errorHandler, notFoundHandler } from './middlewares/errorHandler.js';
import { configDotenv } from 'dotenv';

const app = express();

configDotenv({ path: '.env' }); 

// Flutter on Android/iOS is not subject to CORS, but Flutter web and browser
// based debugging are. `cors()` reflects every origin, which is safe here
// because this API is public, token-less and does not use cookies.
app.use(cors());

app.use(express.json({ limit: '1mb' }));

// Lightweight connectivity check you can hit from Postman or the emulator.
app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

app.use('/api/ai', aiRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
