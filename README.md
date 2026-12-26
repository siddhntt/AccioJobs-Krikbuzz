# Krikbuzz Live

Real-time cricket match centre built with Express, native WebSockets (`ws`), PostgreSQL, Redis Pub/Sub, React, Tailwind CSS, Three.js (`@react-three/fiber`), and grounded Gemini/Groq AI.

- **Live Deployment:** https://krikbuzz-live-6nuf.onrender.com
- **Architecture & Trade-offs:** See [ARCHITECTURE.md](./ARCHITECTURE.md)

## Test Logins

- **Admin (seeded automatically on startup):**
  - Email: `admin@krikbuzz.live`
  - Password: `AdminPassword123!`
- **Fan account:** Sign up via the **Sign in -> Sign up** modal (or `POST /api/auth/signup`). Public signup always enforces `role: "fan"` on the server.

## Feature Status

| Requirement | Status | Implementation |
| --- | --- | --- |
| M1 Auth & Roles | Done | `bcryptjs`, JWT bearer auth, server-enforced `fan` on signup, `requireRole('admin')` (`403`) on `/simulate` |
| M2 Live Feed & Scorecard | Done | Transactional `seq` (`SELECT ... FOR UPDATE`), legal-ball overs, wides/noballs/byes/legbyes, looping `demo` simulator |
| M3 Realtime & Replay | Done | Native `ws` `/ws?matchId=demo&since=<seq>`, `<1s` live fan-out, subscribe-before-query replay |
| M4 Predictions & Leaderboard | Done | `0-5`, `6-10`, `11+` over buckets, lock check (`409`), DB unique guard, `10/3/0` scoring, live leaderboard |
| M5 Fan Chat | Done | Real-time broadcast, atomic Redis Lua sliding window (5 msgs / 10s -> `429`), fast + LLM moderation (`422`) |
| M6 AI Commentary & Q&A | Done | Non-blocking AI commentary with instant fallback; grounded SQL-backed `"Ask the match"` with out-of-scope refusal |
| M7 Product Quality | Done | Mobile-first responsive layout, team-colored score band, loading/empty/error states, accessible `<dialog>` & keyboard tabs |
| G1 2-Instance WS Scaling | Done | `api-1` + `api-2` behind `nginx` synchronized via Redis Pub/Sub (`docker compose --profile scale up --build`) |
| G2 AI Innings Summary | Done | 3 grounded highlights generated and broadcast when innings 1 or 2 concludes |
| Bonus: Wicket Alerts | Done | Browser Notification permission toggle for live wicket alerts |
| Bonus: Offline PWA | Done | `manifest.webmanifest`, `sw.js` service worker, and `localStorage` offline scorecard cache |
| Bonus: Voice Q&A | Done | Browser Web Speech API microphone input in top bar and Ask tab |
| Bonus: 3D Innings Skyline | Done | Lazy-loaded Three.js (`@react-three/fiber`) over-by-over 3D towers with WebGL & reduced-motion support |

## Required API & WebSocket Contract

- `GET /api/health` -> `{ "status": "ok" }`
- `POST /api/auth/signup` `{ email, password, name }` -> `{ "token", "user" }`
- `POST /api/auth/login` `{ email, password }` -> `{ "token", "user" }`
- `GET /api/matches` -> `{ "matches": [...] }`
- `GET /api/matches/:id/balls?since=<seq>` -> `{ "balls": [...] }`
- `WS /ws?matchId=<id>&since=<seq>` -> JSON `{ "type": "ball", "seq": <int>, ... }`
- `POST /api/matches/:id/predictions` `{ innings, over, bucket }`
- `GET /api/matches/:id/leaderboard` -> `{ "leaderboard": [...] }`
- `POST /api/matches/:id/chat` `{ text }` -> `201` / `422` (abuse) / `429` (rate limit)
- `POST /api/matches/:id/ask` `{ question }` -> `{ "answer": "..." }`
- `POST /api/matches/:id/simulate` (Admin only) -> `201` / `403`

## Local Setup

1. Copy `.env.example` to `.env` and add `GEMINI_API_KEY` (and optionally `GROQ_API_KEY`):
   ```bash
   cp .env.example .env
   ```
2. Start PostgreSQL and Redis:
   ```bash
   docker compose up -d postgres redis
   ```
3. Install dependencies and start API + web dev servers:
   ```bash
   npm install
   npm run dev:api
   npm run dev:web
   ```
- Web client: http://localhost:5173
- API + WebSocket: http://localhost:4000

## Running Tests

Unit tests (cricket math, fallback commentary, moderation, grounded deterministic Q&A):
```bash
npm run test:unit
```

Contract & 50-client WebSocket load tests (against local server or live Render URL):
```bash
# Local
npm run test:contract
npm run test:load

# Live Render deployment (PowerShell)
$env:API_URL = "https://krikbuzz-live-6nuf.onrender.com"
npm run test:contract
npm run test:load
```

## 2-Instance Horizontal Scaling (G1)

```bash
docker compose --profile scale up --build
```
Nginx listens on `http://localhost:8080`, serving the built React SPA and load-balancing HTTP + `/ws` across `api-1` (`ENABLE_SIMULATOR=true`) and `api-2` (`ENABLE_SIMULATOR=false`) synchronized over Redis Pub/Sub.

## AI Usage Log

- **Development assistance:** Used AI coding assistance across the 5-day build for database schema design, Express/WebSocket hub scaffolding, React + Three.js UI implementation, Render deployment config, and test suite generation. Every file, endpoint, and test assertion was reviewed and verified live against local Docker and the Render deployment.
- **Runtime AI inside the app (`apps/api/src/services/llmService.js`):**
  - Primary model: Gemini (`gemini-2.5-flash-lite` with `/models` fallback discovery), automatic failover to Groq (`llama-3.1-8b-instant`).
  - Used for asynchronous single-line ball commentary (`M6a`), grounded match Q&A (`M6b`), family-friendly chat moderation (`M5`), and 3-bullet innings highlights (`G2`).
  - All stats queries compute verified totals in SQL/JS first and enforce zero hallucination via strict prompt rules and deterministic fallbacks.
