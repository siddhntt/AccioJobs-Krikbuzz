# Krikbuzz Live

Real-time cricket match centre.

## Progress
- **Day 1:** Auth & roles, PostgreSQL schema, cricket math, always-live `demo` ball simulator.
- **Day 2:** Redis Pub/Sub event bus, native WebSocket `/ws?matchId=<id>&since=<seq>` with race-free reconnect replay, over-runs predictions (`0-5`, `6-10`, `11+`), and live leaderboard.

## Setup (Day 2)

1. Ensure `.env` includes `REDIS_URL=redis://localhost:6379` (see `.env.example`).
2. Start PostgreSQL and Redis:
   ```bash
   docker compose up -d postgres redis
   ```
3. Start the API + WebSocket server:
   ```bash
   npm run dev:api
   ```
4. Run unit tests:
   ```bash
   npm run test:unit
   ```

## Endpoints Implemented (Days 1–2)

- `GET /api/health` → `{ "status": "ok" }`
- `POST /api/auth/signup` `{ email, password, name }` → `{ token, user }` (role forced to `fan`)
- `POST /api/auth/login` `{ email, password }` → `{ token, user }`
- `GET /api/matches`
- `GET /api/matches/:id/balls?since=<seq>` → `{ balls: [...] }`
- `WS /ws?matchId=<id>&since=<seq>` → `{ type: "ball", seq, ... }`
- `POST /api/matches/:id/predictions` `{ innings, over, bucket }`
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/simulate` (Admin role only)
