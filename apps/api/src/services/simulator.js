import { env } from '../config/env.js';
import { publishMatchEvent } from './eventBus.js';
import { getLeaderboard, getMatchById, recordDelivery } from './matchService.js';

const WICKET_TYPES = ['caught', 'bowled', 'lbw', 'run out', 'stumped'];

/**
 * Generates a realistic cricket delivery weighted toward exciting match play.
 */
export function generateRandomDelivery() {
  const roll = Math.random();
  if (roll < 0.06) {
    return {
      runsBatter: 0,
      extraType: 'wide',
      extras: 1,
      isWicket: false,
    };
  }
  if (roll < 0.09) {
    return {
      runsBatter: Math.random() < 0.5 ? 1 : 4,
      extraType: 'noball',
      extras: 1,
      isWicket: false,
    };
  }
  if (roll < 0.16) {
    return {
      runsBatter: 0,
      extraType: 'none',
      extras: 0,
      isWicket: true,
      wicketType: WICKET_TYPES[Math.floor(Math.random() * WICKET_TYPES.length)],
    };
  }
  if (roll < 0.34) {
    return { runsBatter: 0, extraType: 'none', extras: 0, isWicket: false };
  }
  if (roll < 0.64) {
    return { runsBatter: 1, extraType: 'none', extras: 0, isWicket: false };
  }
  if (roll < 0.76) {
    return { runsBatter: 2, extraType: 'none', extras: 0, isWicket: false };
  }
  if (roll < 0.90) {
    return { runsBatter: 4, extraType: 'none', extras: 0, isWicket: false };
  }
  return { runsBatter: 6, extraType: 'none', extras: 0, isWicket: false };
}

/**
 * Persists a delivery and immediately publishes it over Redis Pub/Sub -> WebSockets (< 1s).
 */
export async function emitMatchDelivery(matchId, input) {
  const delivery = input ?? generateRandomDelivery();
  const result = await recordDelivery(matchId, delivery);

  await publishMatchEvent(matchId, {
    type: 'ball',
    ...result.ball,
  });

  if (result.cycleReset || result.matchState.status !== 'live') {
    await publishMatchEvent(matchId, {
      type: 'match_state',
      matchId,
      ...result.matchState,
    });
  }

  if (result.overScored) {
    const leaderboard = await getLeaderboard(matchId);
    await publishMatchEvent(matchId, {
      type: 'leaderboard',
      matchId,
      leaderboard,
    });
  }

  const b = result.ball;
  console.log(
    `[ball #${b.seq}] ${b.battingTeam} ${b.totalRuns}/${b.totalWickets} (${b.overs}) | ${b.bowler} to ${b.batsman}`,
  );
  return result;
}

let simulatorTimer = null;
let ticking = false;
let pauseTicksRemaining = 0;

/**
 * Starts the forever-looping background ball simulator for match 'demo'.
 */
export function startDemoSimulator() {
  if (!env.ENABLE_SIMULATOR || simulatorTimer) return;

  console.log(
    `[simulator] starting always-live demo match loop every ${env.DEMO_BALL_INTERVAL_MS}ms`,
  );

  simulatorTimer = setInterval(() => {
    if (ticking) return;
    ticking = true;

    void (async () => {
      try {
        if (pauseTicksRemaining > 0) {
          pauseTicksRemaining -= 1;
          return;
        }

        const match = await getMatchById('demo');
        if (!match) return;

        const res = await emitMatchDelivery('demo');
        if (
          res.matchState.status === 'innings_break' ||
          res.matchState.status === 'completed'
        ) {
          pauseTicksRemaining = 2;
        }
      } catch (err) {
        console.error('[simulator] tick error:', err);
      } finally {
        ticking = false;
      }
    })();
  }, env.DEMO_BALL_INTERVAL_MS);
}

export function stopDemoSimulator() {
  if (simulatorTimer) {
    clearInterval(simulatorTimer);
    simulatorTimer = null;
  }
}
