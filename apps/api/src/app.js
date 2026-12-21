import cors from 'cors';
import express from 'express';
import { pool } from './db/pool.js';
import { authRouter } from './routes/auth.js';
import { matchesRouter } from './routes/matches.js';

export function createApp() {
  const app = express();

  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'error' });
    }
  });

  app.use('/api/auth', authRouter);
  app.use('/api/matches', matchesRouter);

  app.use((err, _req, res, _next) => {
    console.error('[api] unhandled error:', err);
    res.status(err.status || 500).json({
      error: err.message || 'Internal server error',
    });
  });

  return app;
}
