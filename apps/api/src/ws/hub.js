import { WebSocketServer, WebSocket } from 'ws';
import { getBallsSince } from '../services/matchService.js';
import { subscribeMatchEvents } from '../services/eventBus.js';

/**
 * Attaches the native WebSocket hub at /ws?matchId=<id>&since=<seq>.
 *
 * Race-free reconnect replay algorithm:
 * 1. Subscribe to Redis Pub/Sub FIRST and buffer live events during replay.
 * 2. Query PostgreSQL for all balls with seq > since ORDER BY seq ASC.
 * 3. Send replayed balls while tracking lastSentSeq.
 * 4. Drain buffered live events, skipping any ball with seq <= lastSentSeq (dedup).
 * 5. Switch socket to direct live forwarding.
 */
export function attachWebSocketHub(server) {
  const wss = new WebSocketServer({ server, path: '/ws' });

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (client.isAlive === false) {
        client.terminate();
        continue;
      }
      client.isAlive = false;
      client.ping();
    }
  }, 25_000);

  wss.on('close', () => {
    clearInterval(heartbeat);
  });

  wss.on('connection', async (ws, req) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    let url;
    try {
      url = new URL(req.url || '/ws', 'http://localhost');
    } catch {
      ws.close(1008, 'Invalid WebSocket URL');
      return;
    }

    const matchId = url.searchParams.get('matchId') || 'demo';
    const sinceParam = url.searchParams.get('since');
    const sinceSeq =
      sinceParam !== null && sinceParam !== '' && Number.isFinite(Number(sinceParam))
        ? Math.max(0, Math.floor(Number(sinceParam)))
        : null;

    let isReplaying = sinceSeq !== null;
    let lastSentSeq = sinceSeq ?? 0;
    const liveBuffer = [];

    const safeSend = (payload) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(payload));
      }
    };

    const handleLiveEvent = (event) => {
      if (isReplaying) {
        liveBuffer.push(event);
        return;
      }
      if (event.type === 'ball') {
        if (event.seq <= lastSentSeq) return;
        lastSentSeq = event.seq;
      }
      safeSend(event);
    };

    let unsubscribe = () => {};

    try {
      // Step 1: Subscribe to live Pub/Sub BEFORE querying DB so zero balls are lost
      unsubscribe = await subscribeMatchEvents(matchId, handleLiveEvent);

      // Step 2 & 3: Replay missed balls from Postgres in exact seq order
      if (sinceSeq !== null) {
        const missed = await getBallsSince(matchId, sinceSeq);
        for (const ball of missed) {
          if (ws.readyState !== WebSocket.OPEN) break;
          if (ball.seq <= lastSentSeq) continue;
          lastSentSeq = ball.seq;
          safeSend({ type: 'ball', ...ball });
        }
      }

      // Step 4 & 5: Drain buffer deduplicated by seq, then enable direct live forwarding
      while (liveBuffer.length > 0) {
        const event = liveBuffer.shift();
        if (event.type === 'ball') {
          if (event.seq <= lastSentSeq) continue;
          lastSentSeq = event.seq;
        }
        safeSend(event);
      }
      isReplaying = false;
    } catch (err) {
      console.error('[ws] connection setup error:', err);
      unsubscribe();
      ws.close(1011, 'Server error during stream setup');
      return;
    }

    ws.on('close', () => {
      unsubscribe();
    });
  });

  return wss;
}
