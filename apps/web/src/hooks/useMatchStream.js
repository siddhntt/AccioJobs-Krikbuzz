import { useEffect, useRef, useState } from 'react';

export function buildWsUrl(matchId, sinceSeq) {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams({ matchId });
  if (sinceSeq !== null && sinceSeq !== undefined && sinceSeq >= 0) {
    params.set('since', String(sinceSeq));
  }
  return `${protocol}//${window.location.host}/ws?${params.toString()}`;
}

/**
 * Maintains a resilient WebSocket connection to /ws?matchId=...&since=...
 * Tracks the highest seq received so any disconnect automatically replays
 * missed balls in order upon reconnect with jittered backoff.
 */
export function useMatchStream({
  matchId,
  initialSeq,
  enabled = true,
  onBall,
  onCommentary,
  onChat,
  onLeaderboard,
  onSummary,
  onMatchState,
}) {
  const [status, setStatus] = useState(
    navigator.onLine ? 'connecting' : 'offline',
  );
  const lastSeqRef = useRef(initialSeq ?? 0);
  const callbacksRef = useRef({
    onBall,
    onCommentary,
    onChat,
    onLeaderboard,
    onSummary,
    onMatchState,
  });

  useEffect(() => {
    callbacksRef.current = {
      onBall,
      onCommentary,
      onChat,
      onLeaderboard,
      onSummary,
      onMatchState,
    };
  }, [onBall, onCommentary, onChat, onLeaderboard, onSummary, onMatchState]);

  useEffect(() => {
    if (typeof initialSeq === 'number' && initialSeq > lastSeqRef.current) {
      lastSeqRef.current = initialSeq;
    }
  }, [initialSeq]);

  useEffect(() => {
    if (!enabled) return undefined;

    let closedByUser = false;
    let ws = null;
    let retryTimer = null;
    let retryAttempt = 0;

    const connect = () => {
      if (closedByUser) return;
      if (!navigator.onLine) {
        setStatus('offline');
        return;
      }

      setStatus(retryAttempt === 0 ? 'connecting' : 'reconnecting');
      const url = buildWsUrl(matchId, lastSeqRef.current);
      ws = new WebSocket(url);

      ws.onopen = () => {
        retryAttempt = 0;
        setStatus('live');
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'ball') {
            if (typeof msg.seq === 'number' && msg.seq > lastSeqRef.current) {
              lastSeqRef.current = msg.seq;
            }
            callbacksRef.current.onBall?.(msg);
          } else if (msg.type === 'commentary') {
            callbacksRef.current.onCommentary?.(msg);
          } else if (msg.type === 'chat') {
            callbacksRef.current.onChat?.(msg.message);
          } else if (msg.type === 'leaderboard') {
            callbacksRef.current.onLeaderboard?.(msg.leaderboard);
          } else if (msg.type === 'summary') {
            callbacksRef.current.onSummary?.(msg);
          } else if (msg.type === 'match_state') {
            callbacksRef.current.onMatchState?.(msg);
          }
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onclose = () => {
        if (closedByUser) return;
        if (!navigator.onLine) {
          setStatus('offline');
          return;
        }
        setStatus('reconnecting');
        const delay =
          Math.min(8000, 800 * 2 ** retryAttempt) + Math.random() * 400;
        retryAttempt += 1;
        retryTimer = setTimeout(connect, delay);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    const handleOnline = () => {
      retryAttempt = 0;
      connect();
    };
    const handleOffline = () => {
      setStatus('offline');
      ws?.close();
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    connect();

    return () => {
      closedByUser = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (retryTimer) clearTimeout(retryTimer);
      ws?.close();
    };
  }, [matchId, enabled]);

  return { streamStatus: status };
}
