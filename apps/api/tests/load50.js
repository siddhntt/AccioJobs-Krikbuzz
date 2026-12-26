import assert from 'node:assert/strict';
import WebSocket from 'ws';

const BASE_URL = (process.env.API_URL || 'http://localhost:4000').replace(/\/$/, '');
const WS_URL = BASE_URL.replace(/^http/i, 'ws');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@krikbuzz.live';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'AdminPassword123!';
const CLIENT_COUNT = 50;

async function jsonPost(path, body, token = null) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`POST ${path} failed (${res.status}): ${JSON.stringify(data)}`);
  }
  return data;
}

function openClient(sinceSeq) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_URL}/ws?matchId=demo&since=${sinceSeq}`);
    const received = new Map();
    const timer = setTimeout(
      () => reject(new Error('Client WS open timeout')),
      15000,
    );

    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'ball') {
        received.set(msg.seq, Date.now());
      }
    });
    ws.once('open', () => {
      clearTimeout(timer);
      resolve({ ws, received });
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function main() {
  console.log(`[load50] target=${BASE_URL}, clients=${CLIENT_COUNT}`);

  const login = await jsonPost('/api/auth/login', {
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
  });
  const adminToken = login.token;

  const matchRes = await fetch(`${BASE_URL}/api/matches/demo`).then((r) => r.json());
  const startSeq = matchRes.match.lastSeq || 0;

  // 1. Connect 50 concurrent WebSocket clients in small batches to avoid edge TLS burst limits
  const clients = [];
  for (let i = 0; i < CLIENT_COUNT; i += 10) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(10, CLIENT_COUNT - i) }, () =>
        openClient(startSeq),
      ),
    );
    clients.push(...batch);
    if (i + 10 < CLIENT_COUNT) {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
  console.log(`✓ Connected ${clients.length} WebSocket clients`);
  await new Promise((resolve) => setTimeout(resolve, 1000));

  // 2. Trigger a live ball and measure fan-out latency to all 50 clients
  const t0 = Date.now();
  const sim1 = await jsonPost(
    '/api/matches/demo/simulate',
    { runsBatter: 6, extraType: 'none', isWicket: false },
    adminToken,
  );
  const seq1 = sim1.ball.seq;

  await new Promise((resolve, reject) => {
    const deadline = setTimeout(() => {
      const missing = clients.filter((c) => !c.received.has(seq1)).length;
      reject(new Error(`${missing} clients never received ball seq=${seq1} within 3000ms`));
    }, 3000);

    const poll = setInterval(() => {
      if (clients.every((c) => c.received.has(seq1))) {
        clearInterval(poll);
        clearTimeout(deadline);
        resolve();
      }
    }, 10);
  });

  const receiveTimes = clients.map((c) => c.received.get(seq1));
  const minReceive = Math.min(...receiveTimes);
  const maxReceive = Math.max(...receiveTimes);
  const spreadMs = maxReceive - minReceive;
  const totalRoundtripMs = maxReceive - t0;
  console.log(
    `✓ All ${CLIENT_COUNT} clients received seq=${seq1} (fan-out spread ${spreadMs}ms < 1000ms, total RTT ${totalRoundtripMs}ms)`,
  );
  assert.ok(spreadMs < 1000, `Fan-out spread exceeded 1000ms: ${spreadMs}ms`);

  // 3. Reconnect replay test: disconnect 10 clients, emit 3 balls, reconnect with since=seq1
  const disconnected = clients.slice(0, 10);
  for (const c of disconnected) {
    c.ws.close();
  }

  const missedSeqs = [];
  for (let i = 0; i < 3; i++) {
    const sim = await jsonPost(
      '/api/matches/demo/simulate',
      { runsBatter: i + 1, extraType: 'none', isWicket: false },
      adminToken,
    );
    missedSeqs.push(sim.ball.seq);
  }

  const reconnected = await Promise.all(
    Array.from({ length: 10 }, () => {
      return new Promise((resolve, reject) => {
        const ws = new WebSocket(`${WS_URL}/ws?matchId=demo&since=${seq1}`);
        const replayOrder = [];
        const timer = setTimeout(
          () => reject(new Error('Reconnect replay timeout')),
          5000,
        );
        ws.on('message', (raw) => {
          const msg = JSON.parse(String(raw));
          if (msg.type === 'ball') {
            replayOrder.push(msg.seq);
            if (missedSeqs.every((s) => replayOrder.includes(s))) {
              clearTimeout(timer);
              resolve({ ws, replayOrder });
            }
          }
        });
        ws.once('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });
    }),
  );

  for (const client of reconnected) {
    for (let i = 1; i < client.replayOrder.length; i++) {
      assert.ok(
        client.replayOrder[i] > client.replayOrder[i - 1],
        'Replayed balls must arrive in strictly increasing seq order',
      );
    }
    client.ws.close();
  }
  console.log(
    `✓ All 10 reconnected clients replayed missed balls [${missedSeqs.join(', ')}] in order`,
  );

  for (const c of clients.slice(10)) {
    c.ws.close();
  }
  console.log('[load50] ALL CHECKS PASSED');
}

main().catch((err) => {
  console.error('[load50] FAILED:', err);
  process.exit(1);
});
