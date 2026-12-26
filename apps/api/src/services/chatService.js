import crypto from 'node:crypto';
import { pool, redisCmd } from '../db/pool.js';
import { moderateChatMessage } from './llmService.js';
import { publishMatchEvent } from './eventBus.js';

const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 10_000;

const RATE_LIMIT_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window_start = tonumber(ARGV[2])
local max_requests = tonumber(ARGV[3])
local member = ARGV[4]
local ttl_ms = tonumber(ARGV[5])

redis.call('ZREMRANGEBYSCORE', key, '-inf', window_start)
local count = redis.call('ZCARD', key)
if count >= max_requests then
  return {0, count}
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, ttl_ms)
return {1, count + 1}
`;

/**
 * Atomic Redis Lua sliding-window rate limiter:
 * allows at most 5 messages per 10 seconds per user, safe against concurrent bursts.
 */
export async function checkChatRateLimit(userId) {
  const key = `ratelimit:chat:${userId}`;
  const now = Date.now();
  const windowStart = now - RATE_LIMIT_WINDOW_MS;
  const member = `${now}:${crypto.randomUUID()}`;

  const [allowedInt, count] = await redisCmd.eval(
    RATE_LIMIT_LUA,
    1,
    key,
    now,
    windowStart,
    RATE_LIMIT_MAX,
    member,
    RATE_LIMIT_WINDOW_MS + 1000,
  );

  return { allowed: Number(allowedInt) === 1, count: Number(count) };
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
  const mod = await moderateChatMessage(text);
  if (!mod.allowed) {
    const err = new Error(mod.reason || 'Message blocked by moderation.');
    err.status = 422;
    throw err;
  }

  const rate = await checkChatRateLimit(user.id);
  if (!rate.allowed) {
    const err = new Error(
      'Rate limit exceeded: max 5 chat messages per 10 seconds.',
    );
    err.status = 429;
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
