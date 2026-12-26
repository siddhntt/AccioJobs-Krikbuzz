import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import WebSocket from 'ws';

const BASE_URL = (process.env.API_URL || 'http://localhost:4000').replace(/\/$/, '');
const WS_URL = BASE_URL.replace(/^http/i, 'ws');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@krikbuzz.live';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'AdminPassword123!';

async function request(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

function connectWs(sinceSeq) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_URL}/ws?matchId=demo&since=${sinceSeq}`);
    const timer = setTimeout(
      () => reject(new Error('WebSocket connect timeout')),
      5000,
    );
    ws.once('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function main() {
  console.log(`[contract] target: ${BASE_URL}`);

  // 1. Health check
  const health = await request('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.status, 'ok');
  console.log('✓ GET /api/health');

  // 2. Auth: signup forces role='fan', login returns token, admin simulate enforces role
  const suffix = crypto.randomBytes(4).toString('hex');
  const fanEmail = `contract-${suffix}@test.com`;
  const signup = await request('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({
      email: fanEmail,
      password: 'password123',
      name: `Fan ${suffix}`,
      role: 'admin',
    }),
  });
  assert.equal(signup.status, 201);
  assert.ok(signup.body.token);
  assert.equal(signup.body.user?.role, 'fan');

  const fanLogin = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: fanEmail, password: 'password123' }),
  });
  assert.equal(fanLogin.status, 200);
  const fanToken = fanLogin.body.token;
  assert.ok(fanToken);

  const fanSim = await request('/api/matches/demo/simulate', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ runsBatter: 1 }),
  });
  assert.equal(fanSim.status, 403);

  const adminLogin = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.body.token;
  assert.equal(adminLogin.body.user?.role, 'admin');
  console.log('✓ Auth signup/login & server role enforcement');

  // 3. Matches & initial balls
  const matchesRes = await request('/api/matches');
  assert.equal(matchesRes.status, 200);
  const demo = matchesRes.body.matches?.find((m) => m.id === 'demo');
  assert.ok(demo, 'demo match must exist');
  const baselineSeq = demo.lastSeq || 0;

  // 4. WebSocket live delivery + replay
  const ws = await connectWs(Math.max(0, baselineSeq - 3));
  const receivedBalls = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw));
    if (msg.type === 'ball') {
      receivedBalls.push(msg);
    }
  });

  const simStart = Date.now();
  const simRes = await request('/api/matches/demo/simulate', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ runsBatter: 4, extraType: 'none', isWicket: false }),
  });
  assert.equal(simRes.status, 201);
  const targetSeq = simRes.body.ball?.seq;
  assert.equal(typeof targetSeq, 'number');
  assert.ok(
    typeof simRes.body.ball?.commentary === 'string' &&
      simRes.body.ball.commentary.trim().length > 0,
    'Simulated ball must carry non-empty commentary',
  );

  await new Promise((resolve, reject) => {
    const deadline = setTimeout(() => {
      reject(new Error(`Did not receive WS ball seq=${targetSeq} within 1500ms`));
    }, 1500);
    const check = setInterval(() => {
      if (receivedBalls.some((b) => b.seq === targetSeq)) {
        clearInterval(check);
        clearTimeout(deadline);
        resolve();
      }
    }, 15);
  });
  const wsLatency = Date.now() - simStart;
  ws.close();

  const replaySeq = Math.max(0, targetSeq - 3);
  const ballsSince = await request(`/api/matches/demo/balls?since=${replaySeq}`);
  assert.equal(ballsSince.status, 200);
  assert.ok(Array.isArray(ballsSince.body.balls));
  assert.ok(ballsSince.body.balls.some((b) => b.seq === targetSeq));
  for (let i = 1; i < ballsSince.body.balls.length; i++) {
    assert.ok(ballsSince.body.balls[i].seq > ballsSince.body.balls[i - 1].seq);
    assert.ok(ballsSince.body.balls[i].commentary?.length > 0);
  }
  console.log(`✓ WebSocket fan-out (${wsLatency}ms) & balls replay`);

  // 5. Predictions: allow future over, reject duplicate & started over
  let currentMatch = (await request('/api/matches/demo')).body.match;
  if (
    currentMatch.status === 'completed' ||
    (currentMatch.innings === 2 &&
      Math.ceil(Math.max(1, currentMatch.scoreboard.legalBalls) / 6) >=
        currentMatch.oversLimit)
  ) {
    for (let i = 0; i < 8; i++) {
      await request('/api/matches/demo/simulate', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          runsBatter: 1,
          extraType: 'none',
          isWicket: false,
        }),
      });
      currentMatch = (await request('/api/matches/demo')).body.match;
      if (currentMatch.innings === 1 && currentMatch.status === 'live') break;
    }
  }

  const highestStartedOver =
    currentMatch.scoreboard.legalBalls === 0
      ? 0
      : Math.floor((currentMatch.scoreboard.legalBalls - 1) / 6) + 1;
  const openOver = currentMatch.oversLimit;
  const targetInnings =
    highestStartedOver >= currentMatch.oversLimit && currentMatch.innings === 1
      ? 2
      : currentMatch.innings;
  const targetOver =
    highestStartedOver >= currentMatch.oversLimit ? 1 : openOver;

  const predOk = await request('/api/matches/demo/predictions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({
      innings: targetInnings,
      over: targetOver,
      bucket: '6-10',
    }),
  });
  assert.equal(predOk.status, 201);

  const predDup = await request('/api/matches/demo/predictions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({
      innings: targetInnings,
      over: targetOver,
      bucket: '11+',
    }),
  });
  assert.equal(predDup.status, 409);

  if (highestStartedOver >= 1 && currentMatch.scoreboard.legalBalls > 0) {
    const predLocked = await request('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({
        innings: currentMatch.innings,
        over: 1,
        bucket: '0-5',
      }),
    });
    assert.equal(predLocked.status, 409);
  }

  const lbRes = await request('/api/matches/demo/leaderboard');
  assert.equal(lbRes.status, 200);
  assert.ok(Array.isArray(lbRes.body.leaderboard));
  console.log('✓ Predictions lock, deduplication & leaderboard');

  // 6. Fan chat: moderation (422) + atomic parallel burst rate limit (429)
  const abuseRes = await request('/api/matches/demo/chat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ text: 'you are a fucking idiot' }),
  });
  assert.equal(abuseRes.status, 422);

  const burst = await Promise.all(
    Array.from({ length: 7 }, (_, i) =>
      request('/api/matches/demo/chat', {
        method: 'POST',
        headers: { Authorization: `Bearer ${fanToken}` },
        body: JSON.stringify({ text: `Great shot #${i + 1}!` }),
      }),
    ),
  );
  const okCount = burst.filter((r) => r.status === 201).length;
  const limitCount = burst.filter((r) => r.status === 429).length;
  assert.equal(okCount, 5, `Expected exactly 5 allowed in burst, got ${okCount}`);
  assert.equal(limitCount, 2, `Expected exactly 2 rate-limited in burst, got ${limitCount}`);
  console.log('✓ Fan chat moderation (422) & atomic burst rate limit (429)');

  // 7. Ask the match: grounded stat & refusal
  const askTop = await request('/api/matches/demo/ask', {
    method: 'POST',
    body: JSON.stringify({ question: 'Who is the top scorer?' }),
  });
  assert.equal(askTop.status, 200);
  assert.ok(typeof askTop.body.answer === 'string' && askTop.body.answer.length > 5);

  const askWeather = await request('/api/matches/demo/ask', {
    method: 'POST',
    body: JSON.stringify({ question: 'What is the stadium weather right now?' }),
  });
  assert.equal(askWeather.status, 200);
  assert.match(askWeather.body.answer, /cannot|don't|do not|only/i);
  console.log('✓ Ask the match grounded answer & guardrail refusal');

  console.log('[contract] ALL CHECKS PASSED');
}

main().catch((err) => {
  console.error('[contract] FAILED:', err);
  process.exit(1);
});
