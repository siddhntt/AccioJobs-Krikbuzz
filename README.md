# Krikbuzz Live

Real-time cricket match centre built with Express, native WebSockets (`ws`), PostgreSQL, Redis Pub/Sub, React, Tailwind CSS, Three.js (`@react-three/fiber`), and grounded Gemini/Groq AI.

## Features

- **Auth & Roles (M1):** Email/password signup and login with bcrypt + JWT. Public signup enforces `fan`; `/api/matches/:id/simulate` requires `admin` (`403` for fans).
- **Live Match Feed & Simulator (M2):** Transactional PostgreSQL sequence numbers (`seq`) with `SELECT ... FOR UPDATE`, legal-ball overs calculation, extras (`wide`, `noball`, `bye`, `legbye`), and an always-live forever-looping `demo` match.
- **Realtime WebSocket Hub + Replay (M3):** `/ws?matchId=<id>&since=<seq>` subscribes to Redis Pub/Sub *before* querying missed rows from PostgreSQL so reconnecting fans never drop or duplicate balls.
- **Over Predictions & Leaderboard (M4):** Predict `0-5`, `6-10`, or `11+` before an over starts. Locks once the over starts (`409`), prevents double predictions via DB unique constraint, scores `10` (exact) / `3` (adjacent) / `0` (miss) when the over finishes, and broadcasts leaderboard updates.
- **Fan Chat (M5):** Real-time per-match chat with an atomic Redis Lua sliding-window rate limit (5 messages per 10 seconds -> `429`) and fast + AI moderation blocking abuse (`422`).
- **Grounded AI (M6):** Asynchronous non-blocking ball commentary (with instant deterministic fallback so wire balls are never empty) and grounded `"Ask the match"` stats Q&A that refuses out-of-scope questions without hallucinating numbers.
- **Scaling & Bonus (G1, G2, PWA, 3D, Voice):**
  - **G1:** 2-instance horizontal scaling (`api-1` + `api-2` behind `nginx`) synchronized via Redis Pub/Sub.
  - **G2:** 3-highlight AI innings summary when each innings ends.
  - **3D Innings Skyline:** Interactive Three.js over-by-over tower visualization with WebGL fallback, reduced-motion support, drag orbit, and keyboard controls.
  - **PWA & Voice:** Offline scorecard caching, service worker, wicket browser notifications, and browser speech recognition for `"Ask the match"`.

## Local Development

```bash
cp .env.example .env
docker compose up -d postgres redis
npm install
npm run dev:api
npm run dev:web
```

- Web UI: http://localhost:5173
- API + WS: http://localhost:4000

## Running Tests

Unit tests (no Docker needed):

```bash
npm run test:unit
```

Contract & 50-client WebSocket load tests (with Postgres, Redis, and API running):

```bash
npm run test:contract
npm run test:load
```

## 2-Instance Horizontal Scaling (G1)

```bash
docker compose --profile scale up --build
```

Nginx serves the built app and load-balances HTTP + `/ws` across `api-1` and `api-2` on http://localhost:8080, while `api-1` runs the demo simulator and broadcasts every event across Redis Pub/Sub to clients connected to `api-2`.
