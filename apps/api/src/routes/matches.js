import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { checkOverLock } from '../services/cricketMath.js';
import { getRecentChatMessages, postChatMessage } from '../services/chatService.js';
import { touchActiveViewer } from '../services/eventBus.js';
import { answerMatchQuestion } from '../services/llmService.js';
import {
  getBallsSince,
  getLeaderboard,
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
    await touchActiveViewer(req.params.id);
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

    await touchActiveViewer(req.params.id);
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

const predictionSchema = z.object({
  innings: z.coerce.number().int().min(1).max(2),
  over: z.coerce.number().int().min(1),
  bucket: z.enum(['0-5', '6-10', '11+']),
});

matchesRouter.get('/:id/predictions/me', requireAuth, async (req, res, next) => {
  try {
    const match = await getMatchById(req.params.id);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const rows = await pool.query(
      `SELECT id, match_id, user_id, cycle, innings, over_number, bucket, points, status, created_at
       FROM predictions
       WHERE match_id = $1 AND user_id = $2 AND cycle = $3
       ORDER BY innings ASC, over_number ASC`,
      [req.params.id, req.user.id, match.cycle],
    );
    res.json({
      predictions: rows.rows.map((r) => ({
        id: r.id,
        matchId: r.match_id,
        userId: r.user_id,
        cycle: r.cycle,
        innings: r.innings,
        over: r.over_number,
        bucket: r.bucket,
        points: r.points,
        status: r.status,
        createdAt: r.created_at.toISOString(),
      })),
    });
  } catch (err) {
    next(err);
  }
});

matchesRouter.post('/:id/predictions', requireAuth, async (req, res, next) => {
  try {
    const parsed = predictionSchema.safeParse(req.body);
    if (!parsed.success) {
      res
        .status(400)
        .json({ error: parsed.error.issues[0]?.message ?? 'Invalid prediction' });
      return;
    }

    const match = await getMatchById(req.params.id);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const { innings, over, bucket } = parsed.data;

    const maxOverRes = await pool.query(
      `SELECT COALESCE(MAX(over_number), 0) AS max_over
       FROM balls
       WHERE match_id = $1 AND cycle = $2 AND innings = $3`,
      [match.id, match.cycle, match.innings],
    );
    const highestStartedOver = Number(maxOverRes.rows[0]?.max_over ?? 0);

    const lockCheck = checkOverLock({
      matchStatus: match.status,
      currentInnings: match.innings,
      highestStartedOverInInnings: highestStartedOver,
      oversLimit: match.oversLimit,
      targetInnings: innings,
      targetOver: over,
    });

    if (lockCheck.locked) {
      res.status(409).json({ error: lockCheck.reason });
      return;
    }

    try {
      const id = crypto.randomUUID();
      const inserted = await pool.query(
        `INSERT INTO predictions (id, match_id, user_id, cycle, innings, over_number, bucket)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, match_id, user_id, cycle, innings, over_number, bucket, points, status, created_at`,
        [id, match.id, req.user.id, match.cycle, innings, over, bucket],
      );
      const r = inserted.rows[0];
      res.status(201).json({
        prediction: {
          id: r.id,
          matchId: r.match_id,
          userId: r.user_id,
          cycle: r.cycle,
          innings: r.innings,
          over: r.over_number,
          bucket: r.bucket,
          points: r.points,
          status: r.status,
          createdAt: r.created_at.toISOString(),
        },
      });
    } catch (err) {
      if (err.code === '23505') {
        res.status(409).json({
          error: `You already placed a prediction for innings ${innings}, over ${over}`,
        });
        return;
      }
      throw err;
    }
  } catch (err) {
    next(err);
  }
});

matchesRouter.get('/:id/leaderboard', async (req, res, next) => {
  try {
    const match = await getMatchById(req.params.id);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const leaderboard = await getLeaderboard(req.params.id);
    res.json({ leaderboard });
  } catch (err) {
    next(err);
  }
});

matchesRouter.get('/:id/chat', async (req, res, next) => {
  try {
    const match = await getMatchById(req.params.id);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const messages = await getRecentChatMessages(req.params.id, 50);
    res.json({ messages });
  } catch (err) {
    next(err);
  }
});

const chatSchema = z.object({
  text: z.string().trim().min(1, 'Message cannot be empty').max(300),
});

matchesRouter.post('/:id/chat', requireAuth, async (req, res, next) => {
  try {
    const parsed = chatSchema.safeParse(req.body);
    if (!parsed.success) {
      res
        .status(400)
        .json({ error: parsed.error.issues[0]?.message ?? 'Invalid message' });
      return;
    }

    const match = await getMatchById(req.params.id);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const message = await postChatMessage({
      matchId: req.params.id,
      user: req.user,
      text: parsed.data.text,
    });
    res.status(201).json({ message });
  } catch (err) {
    if (err.status === 429 || err.status === 422) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    next(err);
  }
});

const askSchema = z.object({
  question: z.string().trim().min(2, 'Question is too short').max(300),
});

matchesRouter.post('/:id/ask', async (req, res, next) => {
  try {
    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) {
      res
        .status(400)
        .json({ error: parsed.error.issues[0]?.message ?? 'Invalid question' });
      return;
    }

    const match = await getMatchById(req.params.id);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const answer = await answerMatchQuestion(req.params.id, parsed.data.question);
    res.json({ answer });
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

      const result = await emitMatchDelivery(req.params.id, parsed.data, {
        isManualSimulate: true,
      });
      res.status(201).json({
        ball: result.ball,
        matchState: result.matchState,
      });
    } catch (err) {
      next(err);
    }
  },
);
