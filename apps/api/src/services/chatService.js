import crypto from 'node:crypto';
import { pool, redisCmd } from '../db/pool.js';
import { moderateChatMessage } from './llmService.js';
import { publishMatchEvent } from './eventBus.js';

const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 10_000;

/**
 * Redis sorted-set sliding window rate limiter:
 * allows at most 5 messages per 10 seconds per user.
 */
export async function checkChatRateLimit(userId) {
  const key = `ratelimit:chat:${userId}`;
  const now = Date.now();
  const windowStart = now - RATE_LIMIT_WINDOW_MS;

  await redisCmd.zremrangebyscore(key, 0, windowStart);
  const count = await redisCmd.zcard(key);

  if (count >= RATE_LIMIT_MAX) {
    return { allowed: false, count };
  }

  const member = `${now}:${crypto.randomUUID()}`;
  await redisCmd.zadd(key, now, member);
  await redisCmd.pexpire(key, RATE_LIMIT_WINDOW_MS + 1000);

  return { allowed: true, count: count + 1 };
}

export async function getRecentChatMessages(matchId, limit = 50) {
  const res = await pool.query(
    `SELECT id, match_id, user_id, user_name, text, created_at
     FROM chat_messages
     WHERE match_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [matchId, limit],
  );

  return res.rows.reverse().map((r) => ({
    id: r.id,
    matchId: r.match_id,
    userId: r.user_id,
    userName: r.user_name,
    text: r.text,
    createdAt: r.created_at.toISOString(),
  }));
}

export async function postChatMessage({ matchId, user, text }) {
  const rate = await checkChatRateLimit(user.id);
  if (!rate.allowed) {
    const err = new Error(
      'Rate limit exceeded: max 5 chat messages per 10 seconds.',
    );
    err.status = 429;
    throw err;
  }

  const mod = await moderateChatMessage(text);
  if (!mod.allowed) {
    const err = new Error(mod.reason || 'Message blocked by moderation.');
    err.status = 422;
    throw err;
  }

  const id = crypto.randomUUID();
  const res = await pool.query(
    `INSERT INTO chat_messages (id, match_id, user_id, user_name, text)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, match_id, user_id, user_name, text, created_at`,
    [id, matchId, user.id, user.name, text],
  );

  const row = res.rows[0];
  const message = {
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    userName: row.user_name,
    text: row.text,
    createdAt: row.created_at.toISOString(),
  };

  await publishMatchEvent(matchId, {
    type: 'chat',
    matchId,
    message,
  });

  return message;
}
