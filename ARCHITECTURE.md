# Architecture — Krikbuzz Live

Krikbuzz Live is a real-time cricket match centre designed for sub-second live updates, lossless reconnect replay, horizontal WebSocket scaling, and strictly grounded AI features.

## 1. System Architecture

```mermaid
flowchart LR
  C["Web Client (React + PWA + Three.js)"] -->|REST API /api/*| LB["Nginx / Render Edge Proxy"]
  C <-->|WebSocket /ws?matchId=demo&since=seq| LB
  LB --> API1["API Instance 1 (Express + ws + Demo Simulator)"]
  LB --> API2["API Instance 2 (Express + ws)"]
  API1 <-->|SELECT ... FOR UPDATE + Persistence| PG[("PostgreSQL")]
  API2 -->|Queries & Writes| PG
  API1 -->|Publish match:demo:events| RD[("Redis (Pub/Sub + Rate-Limit Lua)")]
  RD -->|Fan-out events to subscribers| API1
  RD -->|Fan-out events to subscribers| API2
  API1 -->|Async Commentary / Summary| LLM["Gemini / Groq LLM"]
  API1 -->|Grounded Ask & Chat Moderation| LLM
  API2 -->|Grounded Ask & Chat Moderation| LLM
```

## 2. Data Model

### PostgreSQL (`apps/api/src/db/schema.sql`)
- **`users`**: `id` (UUID PK), `email` (UNIQUE), `password_hash` (bcrypt), `name`, `role` (`'fan' | 'admin'`, public signup always enforces `'fan'`), `created_at`.
- **`matches`**: `id` (`'demo'`), `title`, `team_a`, `team_b`, `status` (`'live' | 'innings_break' | 'completed'`), `innings` (`1 | 2`), `overs_limit`, `cycle` (increments on loop reset), `target`, `last_seq`, `innings1_summary` (JSONB), `innings2_summary` (JSONB), `updated_at`.
- **`balls`**: `id`, `match_id`, `seq` (unique per match, monotonically increasing integer), `cycle`, `innings`, `over_number`, `ball_in_over`, `batting_team`, `bowling_team`, `batsman`, `non_striker`, `bowler`, `runs_batter`, `extras`, `extra_type` (`'none' | 'wide' | 'noball' | 'bye' | 'legbye'`), `is_legal`, `is_wicket`, `wicket_type`, `dismissed_player`, `total_runs`, `total_wickets`, `legal_balls`, `commentary`, `created_at`. Indexed on `(match_id, seq)` and `(match_id, cycle, innings, over_number)`.
- **`predictions`**: `id`, `match_id`, `user_id`, `cycle`, `innings`, `over_number`, `bucket` (`'0-5' | '6-10' | '11+'`), `points` (`10`, `3`, or `0`), `status` (`'pending' | 'scored'`), `created_at`. Unique constraint on `(match_id, user_id, cycle, innings, over_number)` prevents double predictions.
- **`chat_messages`**: `id`, `match_id`, `user_id`, `user_name`, `text`, `created_at`. Indexed on `(match_id, created_at DESC)`.

### Redis (`apps/api/src/services/`)
- **Pub/Sub channels (`match:<matchId>:events`)**: Fan-out for `ball`, `commentary`, `chat`, `leaderboard`, `summary`, and `match_state` events across all API instances.
- **Rate limit sorted sets (`ratelimit:chat:<userId>`)**: Atomic Lua `EVAL` sliding window (5 messages per 10 seconds per user).
- **Active viewer flag (`match:<matchId>:active_viewer`, TTL 60s)**: Ensures background AI commentary runs only when fans are actively watching, preserving free-tier LLM quota.

## 3. Core Engineering Decisions & Walkthrough Answers

### How a reconnecting fan gets missed balls (Race-Free Replay)
1. Client `useMatchStream` tracks the highest `seq` received in `lastSeqRef` and reconnects to `/ws?matchId=demo&since=<lastSeq>` with exponential backoff + jitter.
2. On the server (`apps/api/src/ws/hub.js`), the handler **subscribes to Redis Pub/Sub first** while `isReplaying = true`, buffering any live events arriving during setup.
3. It then queries `SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC` from PostgreSQL and streams all missed deliveries in order.
4. Once DB replay completes, it flushes `liveBuffer`, deduplicates by `seq <= lastSentSeq`, and flips `isReplaying = false` to stream live frames directly.
5. **Trade-off:** Subscribing before querying guarantees zero missed balls during the DB round-trip at the small cost of temporarily buffering a handful of live events per reconnecting socket.

### How AI is prevented from inventing stats (Grounded Guardrails)
1. **Asynchronous ball commentary (M6a):** Every wire ball immediately carries deterministic `fallbackBallCommentary(ball)` built from the Postgres ball record (`commentary` is never null or blocked). Gemini/Groq then asynchronously enriches the single-line commentary from only that ball's JSON (`batsman`, `bowler`, `runsBatter`, `extras`, `score`) and broadcasts a `commentary` update event.
2. **Ask the match (M6b):** `buildGroundedMatchStats` computes exact batter runs/balls/4s/6s/SR, bowler overs/runs/wickets/economy, run rates, and fall of wickets in JavaScript directly from the stored Postgres `balls` rows for the current cycle.
3. The LLM prompt is restricted (`temperature: 0`) to cite *only* numbers in `MATCH_DATA` JSON and explicitly refuse anything outside it (e.g., stadium weather, toss, career stats, future outcomes). If the LLM provider is unreachable or rate-limited, `deterministicAnswer` answers common cricket queries directly from SQL stats and refuses unknown questions.
4. **Chat moderation (M5):** Runs deterministic slur/abuse regex first (`422` immediately) followed by LLM classification before acquiring a Redis chat rate-limit slot, so rejected messages do not consume legitimate fan chat quota.

### Trade-offs & What breaks first at 100,000 fans
- **Current trade-offs:**
  - Dedicated `pg` + `ioredis` connections rather than an ORM keep transactional `SELECT ... FOR UPDATE` sequencing and Redis Lua scripts transparent and zero-magic.
  - Native `ws` avoids Socket.IO protocol overhead and makes contract testing trivial.
- **What breaks first at 100,000 concurrent fans:**
  1. **Single-process WebSocket memory & event-loop JSON serialization:** Serializing and writing `JSON.stringify(payload)` inside one Node process across 100k sockets saturates CPU/memory/file descriptors (`ulimit`). *Fix:* Scale horizontally across multiple WebSocket gateway nodes behind L4/L7 load balancing using Redis Pub/Sub (already implemented in G1) or shard by match.
  2. **Reconnect thundering herd against PostgreSQL:** If 100k clients drop and reconnect simultaneously with `?since=<seq>`, 100k simultaneous `SELECT * FROM balls WHERE seq > $2` queries will exhaust Postgres connections (`max: 20`). *Fix:* Cache the latest cycle's `balls` ring buffer in Redis (`LRANGE` / hash by `seq`) so reconnect replay reads from Redis in sub-millisecond memory instead of hitting PostgreSQL, reserving Postgres strictly for durable writes and cold misses.
  3. **Initial REST load (`GET /api/matches/:id`):** Rebuilding scoreboards directly from SQL on every page load degrades under high concurrency. *Fix:* Cache the computed match snapshot in Redis on every ball write and serve read traffic from cache/CDN edge.
