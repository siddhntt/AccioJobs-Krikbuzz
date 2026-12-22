import { Pool } from 'pg';
import { Redis } from 'ioredis';
import { env } from '../config/env.js';

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 20,
});

/**
 * Redis Pub/Sub requires a dedicated subscriber connection separate from
 * regular commands / publisher connections.
 */
export function createRedisClient(label = 'default') {
  const client = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: 3,
    lazyConnect: false,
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
