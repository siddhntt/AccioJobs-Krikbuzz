import { Pool } from 'pg';
import { Redis } from 'ioredis';
import { env } from '../config/env.js';

function resolvePgSsl(url) {
  if (process.env.DATABASE_SSL === 'false') return undefined;
  if (
    process.env.DATABASE_SSL === 'true' ||
    /sslmode=require|ssl=true|neon\.tech|supabase\.co|render\.com/i.test(url)
  ) {
    return { rejectUnauthorized: false };
  }
  return undefined;
}

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 20,
  ssl: resolvePgSsl(env.DATABASE_URL),
});

/**
 * Redis Pub/Sub requires a dedicated subscriber connection separate from
 * regular commands / publisher connections.
 */
export function createRedisClient(label = 'default') {
  const useTls = env.REDIS_URL.startsWith('rediss://');
  const client = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: 3,
    lazyConnect: false,
    ...(useTls ? { tls: { rejectUnauthorized: false } } : {}),
  });

  client.on('error', (err) => {
    console.error(`[redis:${label}] error:`, err.message);
  });

  return client;
}

export const redisCmd = createRedisClient('cmd');
export const redisPub = createRedisClient('pub');
export const redisSub = createRedisClient('sub');

export async function closeConnections() {
  await Promise.allSettled([
    pool.end(),
    redisCmd.quit(),
    redisPub.quit(),
    redisSub.quit(),
  ]);
}
