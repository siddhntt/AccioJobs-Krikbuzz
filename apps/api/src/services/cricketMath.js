/**
 * Formats legal ball count into standard cricket overs notation (e.g., 14 -> "2.2").
 */
export function formatOvers(legalBalls) {
  const safeBalls = Math.max(0, Math.floor(legalBalls));
  const completedOvers = Math.floor(safeBalls / 6);
  const ballsInCurrentOver = safeBalls % 6;
  return `${completedOvers}.${ballsInCurrentOver}`;
}

/**
 * Computes current run rate (runs per over) using legal balls only.
 */
export function calculateRunRate(totalRuns, legalBalls) {
  if (legalBalls <= 0) return 0;
  return Number(((totalRuns * 6) / legalBalls).toFixed(2));
}

/**
 * Computes required run rate for a chasing team given remaining legal balls.
 */
export function calculateRequiredRunRate(
  target,
  totalRuns,
  legalBalls,
  oversLimit,
) {
  if (target === null || target === undefined) return null;
  const runsNeeded = Math.max(0, target - totalRuns);
  if (runsNeeded === 0) return 0;
  const remainingBalls = oversLimit * 6 - legalBalls;
  if (remainingBalls <= 0) return null;
  return Number(((runsNeeded * 6) / remainingBalls).toFixed(2));
}

/**
 * Determines whether a delivery counts as a legal ball toward the 6-ball over.
 * Wides and no-balls do NOT advance the legal ball count.
 */
export function isLegalDelivery(extraType) {
  return extraType !== 'wide' && extraType !== 'noball';
}

/**
 * Computes 1-indexed over number and ball slot for the next delivery.
 */
export function getOverAndBallSlot(prevLegalBalls, isLegal) {
  const over = Math.floor(prevLegalBalls / 6) + 1;
  if (isLegal) {
    const nextLegalBalls = prevLegalBalls + 1;
    const ballInOver = ((nextLegalBalls - 1) % 6) + 1;
    return {
      over,
      ballInOver,
      nextLegalBalls,
      completesOver: nextLegalBalls % 6 === 0,
    };
  }

  return {
    over,
    ballInOver: (prevLegalBalls % 6) + 1,
    nextLegalBalls: prevLegalBalls,
    completesOver: false,
  };
}

/**
 * Maps total runs scored in an over to its prediction bucket.
 */
export function classifyRunsBucket(runsInOver) {
  if (runsInOver <= 5) return '0-5';
  if (runsInOver <= 10) return '6-10';
  return '11+';
}

const BUCKET_INDEX = {
  '0-5': 0,
  '6-10': 1,
  '11+': 2,
};

/**
 * Scores a fan prediction against the actual over bucket:
 * - 10 points for exact match
 * - 3 points for the adjacent ("next one") bucket
 * - 0 points otherwise
 */
export function scorePrediction(predicted, actual) {
  const diff = Math.abs(BUCKET_INDEX[predicted] - BUCKET_INDEX[actual]);
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

/**
 * Checks whether predictions for (targetInnings, targetOver) are locked.
 * An over locks as soon as its first delivery (legal or extra) is bowled.
 */
export function checkOverLock({
  matchStatus,
  currentInnings,
  highestStartedOverInInnings,
  oversLimit,
  targetInnings,
  targetOver,
}) {
  if (targetInnings !== 1 && targetInnings !== 2) {
    return { locked: true, reason: 'Innings must be 1 or 2' };
  }
  if (targetOver < 1 || targetOver > oversLimit) {
    return {
      locked: true,
      reason: `Over must be between 1 and ${oversLimit}`,
    };
  }
  if (matchStatus === 'completed') {
    return { locked: true, reason: 'Match cycle already completed' };
  }
  if (targetInnings < currentInnings) {
    return { locked: true, reason: 'Innings already finished' };
  }
  if (
    targetInnings === currentInnings &&
    targetOver <= highestStartedOverInInnings
  ) {
    return {
      locked: true,
      reason: `Over ${targetOver} has already started`,
    };
  }

  return { locked: false };
}

/**
 * Short display pill label for a delivery on the live scoreboard.
 */
export function formatBallPillLabel(ball) {
  if (ball.isWicket) return 'W';
  if (ball.extraType === 'wide') return `${ball.runsBatter + ball.extras}Wd`;
  if (ball.extraType === 'noball') return `${ball.runsBatter + ball.extras}Nb`;
  if (ball.extraType === 'bye' || ball.extraType === 'legbye') {
    return `${ball.extras}${ball.extraType === 'bye' ? 'B' : 'Lb'}`;
  }
  if (ball.runsBatter === 0) return '0';
  return String(ball.runsBatter);
}
