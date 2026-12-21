import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../middleware/auth.js';
import {
  getBallsSince,
  getMatchById,
  getRecentCycleBalls,
  listMatches,
} from '../services/matchService.js';
import { emitMatchDelivery } from '../services/simulator.js';

export const matchesRouter = Router();

matchesRouter.get('/', async (_req, res, next) => {
  try {
    const matches = await listMatches();
    res.json({ matches });
  } catch (err) {
    next(err);
  }
});

matchesRouter.get('/:id', async (req, res, next) => {
  try {
    const match = await getMatchById(req.params.id);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    res.json({ match });
  } catch (err) {
    next(err);
  }
});

matchesRouter.get('/:id/balls', async (req, res, next) => {
  try {
    const match = await getMatchById(req.params.id);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const sinceRaw = req.query.since;
    if (sinceRaw !== undefined && sinceRaw !== '') {
      const since = Number(sinceRaw);
      if (!Number.isFinite(since) || since < 0) {
        res.status(400).json({ error: 'since must be a non-negative integer' });
        return;
      }
      const balls = await getBallsSince(req.params.id, Math.floor(since));
      res.json({ balls });
      return;
    }

    const balls = await getRecentCycleBalls(req.params.id, 60);
    res.json({ balls });
  } catch (err) {
    next(err);
  }
});

const simulateSchema = z
  .object({
    runsBatter: z.coerce.number().int().min(0).max(6).optional(),
    extras: z.coerce.number().int().min(0).max(7).optional(),
    extraType: z.enum(['none', 'wide', 'noball', 'bye', 'legbye']).optional(),
    isWicket: z.boolean().optional(),
    wicketType: z.string().max(40).optional(),
    batsman: z.string().max(80).optional(),
    nonStriker: z.string().max(80).optional(),
    bowler: z.string().max(80).optional(),
    commentary: z.string().max(240).optional(),
  })
  .optional();

matchesRouter.post(
  '/:id/simulate',
  requireAuth,
  requireRole('admin'),
  async (req, res, next) => {
    try {
      const parsed = simulateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid simulation payload' });
        return;
      }

      const match = await getMatchById(req.params.id);
      if (!match) {
        res.status(404).json({ error: 'Match not found' });
        return;
      }

      const result = await emitMatchDelivery(req.params.id, parsed.data);
      res.status(201).json({
        ball: result.ball,
        matchState: result.matchState,
      });
    } catch (err) {
      next(err);
    }
  },
);
