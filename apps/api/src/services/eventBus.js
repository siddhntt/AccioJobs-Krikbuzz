import { redisPub, redisSub } from '../db/pool.js';

const localListeners = new Map();
const subscribedChannels = new Set();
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
        listener(event);
      }
    } catch (err) {
      console.error('[eventBus] failed to parse pubsub message:', err);
    }
  });
}

/**
 * Subscribe an in-process listener to a match's Redis Pub/Sub channel.
 * Returns an unsubscribe callback.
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
  if (!subscribedChannels.has(channel)) {
    subscribedChannels.add(channel);
    await redisSub.subscribe(channel);
  }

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
