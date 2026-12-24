# Krikbuzz Live

Real-time cricket match centre.

## Progress
- **Day 1:** Auth & roles, PostgreSQL schema, cricket math, always-live `demo` ball simulator.
- **Day 2:** Redis Pub/Sub event bus, native WebSocket `/ws?matchId=<id>&since=<seq>` with race-free reconnect replay, over-runs predictions (`0-5`, `6-10`, `11+`), and live leaderboard.
- **Day 3:** Fan chat with Redis sliding-window rate limit (5 msgs / 10s → `429`), AI moderation (`422`), non-blocking AI ball commentary, grounded "Ask the match", and 3-highlight innings summaries.

## Setup (Day 3)

1. Ensure `.env` has `REDIS_URL=redis://localhost:6379` and `GEMINI_API_KEY` or `GROQ_API_KEY` (see `.env.example`).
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

## Endpoints Implemented (Days 1–3)

- `GET /api/health` → `{ "status": "ok" }`
- `POST /api/auth/signup` `{ email, password, name }` → `{ token, user }` (role forced to `fan`)
- `POST /api/auth/login` `{ email, password }` → `{ token, user }`
- `GET /api/matches`
- `GET /api/matches/:id/balls?since=<seq>` → `{ balls: [...] }`
- `WS /ws?matchId=<id>&since=<seq>` → `{ type: "ball", seq, ... }`
- `POST /api/matches/:id/predictions` `{ innings, over, bucket }`
- `GET /api/matches/:id/leaderboard`
- `GET /api/matches/:id/chat` & `POST /api/matches/:id/chat` `{ text }`
- `POST /api/matches/:id/ask` `{ question }` → `{ "answer": "..." }`
- `POST /api/matches/:id/simulate` (Admin role only)
