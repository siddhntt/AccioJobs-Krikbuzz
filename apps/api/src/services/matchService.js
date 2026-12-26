import { pool } from '../db/pool.js';
import {
  calculateRequiredRunRate,
  calculateRunRate,
  classifyRunsBucket,
  formatBallPillLabel,
  formatOvers,
  getOverAndBallSlot,
  isLegalDelivery,
  scorePrediction,
} from './cricketMath.js';
import { getTeamRoster } from './rosters.js';
import { fallbackBallCommentary } from './llmService.js';

export function mapBallRow(row) {
  const ball = {
    id: row.id,
    matchId: row.match_id,
    seq: row.seq,
    cycle: row.cycle,
    innings: row.innings,
    over: row.over_number,
    ballInOver: row.ball_in_over,
    battingTeam: row.batting_team,
    bowlingTeam: row.bowling_team,
    batsman: row.batsman,
    nonStriker: row.non_striker,
    bowler: row.bowler,
    runsBatter: row.runs_batter,
    extras: row.extras,
    extraType: row.extra_type,
    isLegal: row.is_legal,
    isWicket: row.is_wicket,
    wicketType: row.wicket_type,
    dismissedPlayer: row.dismissed_player,
    totalRuns: row.total_runs,
    totalWickets: row.total_wickets,
    legalBalls: row.legal_balls,
    overs: formatOvers(row.legal_balls),
    runRate: calculateRunRate(row.total_runs, row.legal_balls),
    commentary: row.commentary,
    createdAt: row.created_at.toISOString(),
  };

  if (!ball.commentary) {
    ball.commentary = fallbackBallCommentary(ball);
  }
  return ball;
}

function getTeamsForInnings(match, innings) {
  return innings === 1
    ? { battingTeam: match.team_a, bowlingTeam: match.team_b }
    : { battingTeam: match.team_b, bowlingTeam: match.team_a };
}

async function buildScoreboard(match) {
  const { battingTeam, bowlingTeam } = getTeamsForInnings(match, match.innings);
  const recentRes = await pool.query(
    `SELECT * FROM balls
     WHERE match_id = $1 AND cycle = $2 AND innings = $3
     ORDER BY seq DESC
     LIMIT 6`,
    [match.id, match.cycle, match.innings],
  );

  const latest = recentRes.rows[0];
  const runs = latest?.total_runs ?? 0;
  const wickets = latest?.total_wickets ?? 0;
  const legalBalls = latest?.legal_balls ?? 0;

  return {
    battingTeam,
    bowlingTeam,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: calculateRunRate(runs, legalBalls),
    target: match.target,
    requiredRunRate:
      match.innings === 2
        ? calculateRequiredRunRate(match.target, runs, legalBalls, match.overs_limit)
        : null,
    recentBalls: [...recentRes.rows].reverse().map((r) => ({
      seq: r.seq,
      label: formatBallPillLabel({
        isWicket: r.is_wicket,
        extraType: r.extra_type,
        runsBatter: r.runs_batter,
        extras: r.extras,
      }),
      isWicket: r.is_wicket,
      runs: r.runs_batter + r.extras,
    })),
  };
}

export async function listMatches() {
  const res = await pool.query(
    "SELECT * FROM matches ORDER BY CASE WHEN id = 'demo' THEN 0 ELSE 1 END, id ASC",
  );
  return Promise.all(
    res.rows.map(async (m) => ({
      id: m.id,
      title: m.title,
      teamA: m.team_a,
      teamB: m.team_b,
      status: m.status,
      innings: m.innings,
      oversLimit: m.overs_limit,
      cycle: m.cycle,
      target: m.target,
      lastSeq: m.last_seq,
      scoreboard: await buildScoreboard(m),
      innings1Summary: m.innings1_summary,
      innings2Summary: m.innings2_summary,
    })),
  );
}

export async function getMatchById(matchId) {
  const res = await pool.query('SELECT * FROM matches WHERE id = $1', [matchId]);
  if (res.rowCount === 0) return null;
  const m = res.rows[0];
  return {
    id: m.id,
    title: m.title,
    teamA: m.team_a,
    teamB: m.team_b,
    status: m.status,
    innings: m.innings,
    oversLimit: m.overs_limit,
    cycle: m.cycle,
    target: m.target,
    lastSeq: m.last_seq,
    scoreboard: await buildScoreboard(m),
    innings1Summary: m.innings1_summary,
    innings2Summary: m.innings2_summary,
  };
}

const inflightSinceQueries = new Map();

export async function getBallsSince(matchId, sinceSeq) {
  const cacheKey = `${matchId}:${sinceSeq}`;
  const existing = inflightSinceQueries.get(cacheKey);
  if (existing) return existing;

  const promise = pool
    .query(
      `SELECT * FROM balls
       WHERE match_id = $1 AND seq > $2
       ORDER BY seq ASC`,
      [matchId, sinceSeq],
    )
    .then((res) => res.rows.map(mapBallRow))
    .finally(() => {
      inflightSinceQueries.delete(cacheKey);
    });

  inflightSinceQueries.set(cacheKey, promise);
  return promise;
}

export async function getRecentCycleBalls(matchId, limit = 60) {
  const matchRes = await pool.query('SELECT cycle FROM matches WHERE id = $1', [
    matchId,
  ]);
  if (matchRes.rowCount === 0) return [];
  const cycle = matchRes.rows[0].cycle;
  const res = await pool.query(
    `SELECT * FROM balls
     WHERE match_id = $1 AND cycle = $2
     ORDER BY seq DESC
     LIMIT $3`,
    [matchId, cycle, limit],
  );
  return res.rows.reverse().map(mapBallRow);
}

function deriveNextActors(prevBall, battingTeam, bowlingTeam, nextOver) {
  const batRoster = getTeamRoster(battingTeam).batters;
  const bowlRoster = getTeamRoster(bowlingTeam).bowlers;
  const bowler = bowlRoster[(nextOver - 1) % bowlRoster.length];

  if (!prevBall) {
    return {
      batsman: batRoster[0],
      nonStriker: batRoster[1],
      bowler,
    };
  }

  let striker = prevBall.batsman;
  let nonStriker = prevBall.non_striker;

  if (prevBall.is_wicket) {
    const nextIdx = Math.min(prevBall.total_wickets + 1, batRoster.length - 1);
    const incoming = batRoster[nextIdx];
    if (prevBall.dismissed_player === nonStriker) {
      nonStriker = incoming;
    } else {
      striker = incoming;
    }
  }

  const runningRuns =
    prevBall.extra_type === 'bye' || prevBall.extra_type === 'legbye'
      ? prevBall.extras
      : prevBall.runs_batter;
  if (runningRuns % 2 === 1) {
    [striker, nonStriker] = [nonStriker, striker];
  }

  if (prevBall.is_legal && prevBall.legal_balls % 6 === 0) {
    [striker, nonStriker] = [nonStriker, striker];
  }

  return { batsman: striker, nonStriker, bowler };
}

async function scoreOverPredictions(client, matchId, cycle, innings, over) {
  const runsRes = await client.query(
    `SELECT COALESCE(SUM(runs_batter + extras), 0) AS total
     FROM balls
     WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_number = $4`,
    [matchId, cycle, innings, over],
  );
  const runsInOver = Number(runsRes.rows[0]?.total ?? 0);
  const actualBucket = classifyRunsBucket(runsInOver);

  const pendingRes = await client.query(
    `SELECT id, bucket FROM predictions
     WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_number = $4 AND status = 'pending'`,
    [matchId, cycle, innings, over],
  );

  for (const pred of pendingRes.rows) {
    const pts = scorePrediction(pred.bucket, actualBucket);
    await client.query(
      `UPDATE predictions SET points = $1, status = 'scored' WHERE id = $2`,
      [pts, pred.id],
    );
  }

  return runsInOver;
}

/**
 * Atomically persists a new delivery inside a PostgreSQL transaction, advances
 * scoreboard state, scores completed-over predictions, and handles innings/cycle transitions.
 */
export async function recordDelivery(matchId, input) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const matchRes = await client.query(
      'SELECT * FROM matches WHERE id = $1 FOR UPDATE',
      [matchId],
    );
    if (matchRes.rowCount === 0) {
      throw new Error(`Match '${matchId}' not found`);
    }

    const match = matchRes.rows[0];
    let cycle = match.cycle;
    let innings = match.innings;
    let status = match.status;
    let target = match.target;
    let cycleReset = false;

    if (status === 'innings_break') {
      innings = 2;
      status = 'live';
    } else if (status === 'completed') {
      cycle += 1;
      innings = 1;
      status = 'live';
      target = null;
      cycleReset = true;
      await client.query(
        `UPDATE matches SET innings1_summary = NULL, innings2_summary = NULL WHERE id = $1`,
        [matchId],
      );
    }

    const prevBallRes = await client.query(
      `SELECT * FROM balls
       WHERE match_id = $1 AND cycle = $2 AND innings = $3
       ORDER BY seq DESC
       LIMIT 1`,
      [matchId, cycle, innings],
    );
    const prevBall = prevBallRes.rows[0];

    const prevRuns = prevBall?.total_runs ?? 0;
    const prevWickets = prevBall?.total_wickets ?? 0;
    const prevLegalBalls = prevBall?.legal_balls ?? 0;

    const extraType = input.extraType ?? 'none';
    const isLegal = isLegalDelivery(extraType);
    const defaultExtras =
      extraType === 'wide' || extraType === 'noball' ? 1 : 0;
    const extras = input.extras ?? defaultExtras;
    const runsBatter = input.runsBatter ?? 0;
    const isWicket = Boolean(input.isWicket);

    const slot = getOverAndBallSlot(prevLegalBalls, isLegal);
    const { battingTeam, bowlingTeam } = getTeamsForInnings(match, innings);
    const actors = deriveNextActors(prevBall, battingTeam, bowlingTeam, slot.over);

    const batsman = input.batsman ?? actors.batsman;
    const nonStriker = input.nonStriker ?? actors.nonStriker;
    const bowler = input.bowler ?? actors.bowler;
    const dismissedPlayer = isWicket ? batsman : null;
    const wicketType = isWicket ? (input.wicketType ?? 'caught') : null;

    const nextTotalRuns = prevRuns + runsBatter + extras;
    const nextTotalWickets = prevWickets + (isWicket ? 1 : 0);
    const nextLegalBalls = slot.nextLegalBalls;
    const nextSeq = match.last_seq + 1;

    const insertedRes = await client.query(
      `INSERT INTO balls (
        match_id, seq, cycle, innings, over_number, ball_in_over,
        batting_team, bowling_team, batsman, non_striker, bowler,
        runs_batter, extras, extra_type, is_legal, is_wicket,
        wicket_type, dismissed_player, total_runs, total_wickets,
        legal_balls, commentary
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8, $9, $10, $11,
        $12, $13, $14, $15, $16,
        $17, $18, $19, $20,
        $21, $22
      ) RETURNING *`,
      [
        matchId,
        nextSeq,
        cycle,
        innings,
        slot.over,
        slot.ballInOver,
        battingTeam,
        bowlingTeam,
        batsman,
        nonStriker,
        bowler,
        runsBatter,
        extras,
        extraType,
        isLegal,
        isWicket,
        wicketType,
        dismissedPlayer,
        nextTotalRuns,
        nextTotalWickets,
        nextLegalBalls,
        input.commentary ?? null,
      ],
    );

    let overScored = null;
    if (slot.completesOver) {
      const runsInOver = await scoreOverPredictions(
        client,
        matchId,
        cycle,
        innings,
        slot.over,
      );
      overScored = { innings, over: slot.over, runsInOver };
    }

    const maxBalls = match.overs_limit * 6;
    const inningsDone =
      nextLegalBalls >= maxBalls ||
      nextTotalWickets >= 10 ||
      (innings === 2 && target !== null && nextTotalRuns >= target);

    let inningsEnded = null;
    if (inningsDone) {
      if (!slot.completesOver) {
        await scoreOverPredictions(client, matchId, cycle, innings, slot.over);
      }
      inningsEnded = { innings, cycle };
      if (innings === 1) {
        target = nextTotalRuns + 1;
        status = 'innings_break';
      } else {
        status = 'completed';
      }
    }

    await client.query(
      `UPDATE matches
       SET last_seq = $1, cycle = $2, innings = $3, status = $4, target = $5, updated_at = NOW()
       WHERE id = $6`,
      [nextSeq, cycle, innings, status, target, matchId],
    );

    await client.query('COMMIT');

    return {
      ball: mapBallRow(insertedRes.rows[0]),
      needsAiCommentary: !insertedRes.rows[0].commentary,
      overScored,
      inningsEnded,
      cycleReset,
      statusChanged: status !== match.status,
      matchState: { status, innings, cycle, target },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function updateBallCommentary(matchId, seq, commentary) {
  await pool.query(
    `UPDATE balls SET commentary = $1 WHERE match_id = $2 AND seq = $3`,
    [commentary, matchId, seq],
  );
}

export async function saveInningsSummary(matchId, innings, highlights) {
  const column = innings === 1 ? 'innings1_summary' : 'innings2_summary';
  await pool.query(
    `UPDATE matches SET ${column} = $1::jsonb WHERE id = $2`,
    [JSON.stringify(highlights), matchId],
  );
}

export async function getLeaderboard(matchId) {
  const matchRes = await pool.query('SELECT cycle FROM matches WHERE id = $1', [
    matchId,
  ]);
  if (matchRes.rowCount === 0) return [];
  const cycle = matchRes.rows[0].cycle;

  const res = await pool.query(
    `SELECT
       u.id AS user_id,
       u.name,
       COALESCE(SUM(p.points), 0) AS points,
       COUNT(p.id) AS predictions_count,
       COUNT(p.id) FILTER (WHERE p.points = 10) AS exact_hits
     FROM predictions p
     JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1 AND p.cycle = $2
     GROUP BY u.id, u.name
     ORDER BY points DESC, exact_hits DESC, predictions_count ASC, u.name ASC
     LIMIT 50`,
    [matchId, cycle],
  );

  return res.rows.map((r, idx) => ({
    rank: idx + 1,
    userId: r.user_id,
    name: r.name,
    points: Number(r.points),
    predictionsCount: Number(r.predictions_count),
    exactHits: Number(r.exact_hits),
  }));
}
