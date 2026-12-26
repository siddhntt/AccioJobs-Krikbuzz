import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { env } from './config/env.js';
import { pool } from './db/pool.js';
import { authRouter } from './routes/auth.js';
import { matchesRouter } from './routes/matches.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDistDir = path.resolve(__dirname, '../../web/dist');

export function createApp() {
  const app = express();

  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ok', instance: env.INSTANCE_ID });
    } catch {
      res.status(503).json({ status: 'error' });
    }
  });

  app.use('/api/auth', authRouter);
  app.use('/api/matches', matchesRouter);

  if (env.SERVE_STATIC) {
    const indexHtml = path.join(webDistDir, 'index.html');
    if (fs.existsSync(indexHtml)) {
      app.use(express.static(webDistDir));
      app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
          next();
          return;
        }
        res.sendFile(indexHtml);
      });
    } else {
      console.warn(`[api] SERVE_STATIC=true but ${indexHtml} was not found`);
    }
  }

  app.use((err, _req, res, _next) => {
    console.error('[api] unhandled error:', err);
    res.status(err.status || 500).json({
      error: err.message || 'Internal server error',
    });
  });

  return app;
}
