import { redisCmd, redisPub, redisSub } from '../db/pool.js';

const localListeners = new Map();
const subscribePromises = new Map();
let subscriberInitialized = false;

function channelFor(matchId) {
  return `match:${matchId}:events`;
}

function ensureRedisSubscriber() {
  if (subscriberInitialized) return;
  subscriberInitialized = true;

  redisSub.on('message', (channel, raw) => {
    const matchId = channel.replace(/^match:/, '').replace(/:events$/, '');
    const listeners = localListeners.get(matchId);
    if (!listeners || listeners.size === 0) return;

    try {
      const event = JSON.parse(raw);
      for (const listener of listeners) {
        listener(event, raw);
      }
    } catch (err) {
      console.error('[eventBus] failed to parse pubsub message:', err);
    }
  });
}

/**
 * Subscribe an in-process listener to a match's Redis Pub/Sub channel.
 * Awaits the shared Redis SUBSCRIBE promise so concurrent WS clients never miss early balls.
 */
export async function subscribeMatchEvents(matchId, listener) {
  ensureRedisSubscriber();

  let set = localListeners.get(matchId);
  if (!set) {
    set = new Set();
    localListeners.set(matchId, set);
  }
  set.add(listener);

  const channel = channelFor(matchId);
  let subPromise = subscribePromises.get(channel);
  if (!subPromise) {
    subPromise = redisSub.subscribe(channel).catch((err) => {
      subscribePromises.delete(channel);
      throw err;
    });
    subscribePromises.set(channel, subPromise);
  }
  await subPromise;

  return () => {
    const current = localListeners.get(matchId);
    current?.delete(listener);
  };
}

/**
 * Publish a match event across all API instances via Redis Pub/Sub.
 */
export async function publishMatchEvent(matchId, event) {
  await redisPub.publish(channelFor(matchId), JSON.stringify(event));
}

/**
 * Marks a match as having an active viewer for 60s so background simulator
 * LLM commentary only runs when fans are actually watching (protects free-tier RPM/RPD).
 */
export async function touchActiveViewer(matchId) {
  try {
    await redisCmd.set(`match:${matchId}:active_viewer`, '1', 'EX', 15);
  } catch {
    // Non-critical optimization
  }
}

export async function hasActiveViewer(matchId) {
  try {
    const val = await redisCmd.exists(`match:${matchId}:active_viewer`);
    return val === 1;
  } catch {
    return false;
  }
}
