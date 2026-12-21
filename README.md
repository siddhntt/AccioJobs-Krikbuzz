# Krikbuzz Live

Real-time cricket match centre (Day 1: Auth, PostgreSQL Data Model, Scorecard Engine & Always-Live Demo Simulator).

## Day 1 Setup

1. Copy `.env.example` to `.env`.
2. Start PostgreSQL:
   ```bash
   docker compose up -d postgres
   ```
3. Install dependencies and start the API:
   ```bash
   npm install
   npm run dev:api
   ```
4. Test unit logic:
   ```bash
   npm run test:unit
   ```

## Endpoints Implemented (Day 1)

- `GET /api/health` → `{ "status": "ok" }`
- `POST /api/auth/signup` `{ email, password, name }` → `{ token, user }` (role forced to `fan`)
- `POST /api/auth/login` `{ email, password }` → `{ token, user }`
- `GET /api/matches`
- `GET /api/matches/:id/balls?since=<seq>` → `{ balls: [...] }`
- `POST /api/matches/:id/simulate` (Admin role only)
