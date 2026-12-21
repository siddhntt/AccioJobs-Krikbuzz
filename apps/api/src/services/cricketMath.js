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
