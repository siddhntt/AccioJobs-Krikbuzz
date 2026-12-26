import { WebSocketServer, WebSocket } from 'ws';
import { getBallsSince } from '../services/matchService.js';
import { subscribeMatchEvents, touchActiveViewer } from '../services/eventBus.js';

/**
 * Attaches the native WebSocket hub at /ws?matchId=<id>&since=<seq>.
 */
export function attachWebSocketHub(server) {
  const wss = new WebSocketServer({ server, path: '/ws' });

  let lastViewerTouchAt = 0;
  const markViewerActive = (matchId) => {
    const now = Date.now();
    if (now - lastViewerTouchAt < 5_000) return;
    lastViewerTouchAt = now;
    void touchActiveViewer(matchId);
  };

  const heartbeat = setInterval(() => {
    if (wss.clients.size > 0) {
      markViewerActive('demo');
    }
    for (const client of wss.clients) {
      if (client.isAlive === false) {
        client.terminate();
        continue;
      }
      client.isAlive = false;
      try {
        client.ping();
      } catch {
        // Ignore closed socket
      }
    }
  }, 40_000);

  const viewerKeepalive = setInterval(() => {
    if (wss.clients.size > 0) {
      markViewerActive('demo');
    }
  }, 10_000);

  wss.on('close', () => {
    clearInterval(heartbeat);
    clearInterval(viewerKeepalive);
  });

  wss.on('connection', async (ws, req) => {
    req.socket?.setNoDelay?.(true);
    req.socket?.setKeepAlive?.(true, 15_000);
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

    const safeSend = (payload, raw = null) => {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(raw ?? JSON.stringify(payload));
        } catch {
          // Socket closed mid-write
        }
      }
    };

    const handleLiveEvent = (event, raw = null) => {
      if (isReplaying) {
        liveBuffer.push(event);
        return;
      }
      if (event.type === 'ball') {
        if (event.seq <= lastSentSeq) return;
        lastSentSeq = event.seq;
      }
      safeSend(event, raw);
    };

    let unsubscribe = () => {};

    try {
      unsubscribe = await subscribeMatchEvents(matchId, handleLiveEvent);
      markViewerActive(matchId);

      if (sinceSeq !== null) {
        const missed = await getBallsSince(matchId, sinceSeq);
        for (const ball of missed) {
          if (ws.readyState !== WebSocket.OPEN) break;
          if (ball.seq <= lastSentSeq) continue;
          lastSentSeq = ball.seq;
          safeSend({ type: 'ball', ...ball });
        }
      }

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
