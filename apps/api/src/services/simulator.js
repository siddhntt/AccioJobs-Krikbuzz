import { env } from '../config/env.js';
import { hasActiveViewer, publishMatchEvent } from './eventBus.js';
import {
  fallbackBallCommentary,
  generateBallCommentary,
  generateInningsSummary,
} from './llmService.js';
import {
  getLeaderboard,
  getMatchById,
  recordDelivery,
  saveInningsSummary,
  updateBallCommentary,
} from './matchService.js';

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

let commentaryInFlightCount = 0;

function isHighlightBall(ball) {
  return (
    ball.isWicket ||
    ball.runsBatter === 4 ||
    ball.runsBatter === 6 ||
    (ball.isLegal && ball.legalBalls % 6 === 0)
  );
}

/**
 * Persists a delivery, publishes it immediately over Redis/WebSockets (< 1s),
 * and generates AI commentary & innings summaries asynchronously (never blocking the ball).
 */
export async function emitMatchDelivery(matchId, input, options = {}) {
  const delivery = input ?? generateRandomDelivery();
  const result = await recordDelivery(matchId, delivery);

  await publishMatchEvent(matchId, {
    type: 'ball',
    ...result.ball,
  });

  if (
    result.cycleReset ||
    result.statusChanged ||
    result.matchState.status !== 'live'
  ) {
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

  // G2: 3-highlight AI innings summary when an innings ends
  if (result.inningsEnded) {
    const { innings, cycle } = result.inningsEnded;
    void (async () => {
      try {
        const highlights = await generateInningsSummary(matchId, cycle, innings);
        await saveInningsSummary(matchId, innings, highlights);
        await publishMatchEvent(matchId, {
          type: 'summary',
          matchId,
          innings,
          highlights,
        });
      } catch (err) {
        console.error('[simulator] failed to generate innings summary:', err);
      }
    })();
  }

  // M6a: Non-blocking AI commentary (up to 2 concurrent, prioritizing key events when busy)
  const canRunCommentary =
    options.isManualSimulate ||
    commentaryInFlightCount < 2 ||
    (commentaryInFlightCount < 3 && isHighlightBall(result.ball));

  if (result.needsAiCommentary && canRunCommentary) {
    commentaryInFlightCount += 1;
    void (async () => {
      try {
        const active =
          options.isManualSimulate || (await hasActiveViewer(matchId));
        const commentary = active
          ? await generateBallCommentary(result.ball)
          : fallbackBallCommentary(result.ball);
        await updateBallCommentary(matchId, result.ball.seq, commentary);
        if (commentary !== result.ball.commentary) {
          await publishMatchEvent(matchId, {
            type: 'commentary',
            matchId,
            seq: result.ball.seq,
            commentary,
          });
        }
      } catch (err) {
        console.error('[simulator] commentary failed:', err);
      } finally {
        commentaryInFlightCount = Math.max(0, commentaryInFlightCount - 1);
      }
    })();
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
