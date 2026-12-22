import { describe, expect, it } from 'vitest';
import {
  calculateRequiredRunRate,
  calculateRunRate,
  checkOverLock,
  classifyRunsBucket,
  formatBallPillLabel,
  formatOvers,
  getOverAndBallSlot,
  isLegalDelivery,
  scorePrediction,
} from '../../src/services/cricketMath.js';

describe('Day 1 & 2 cricketMath', () => {
  it('formats legal balls into overs correctly', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(5)).toBe('0.5');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(14)).toBe('2.2');
  });

  it('does not advance legal balls on wides or no-balls', () => {
    expect(isLegalDelivery('none')).toBe(true);
    expect(isLegalDelivery('bye')).toBe(true);
    expect(isLegalDelivery('legbye')).toBe(true);
    expect(isLegalDelivery('wide')).toBe(false);
    expect(isLegalDelivery('noball')).toBe(false);

    const wideSlot = getOverAndBallSlot(5, false);
    expect(wideSlot.over).toBe(1);
    expect(wideSlot.nextLegalBalls).toBe(5);
    expect(wideSlot.completesOver).toBe(false);

    const finalLegalSlot = getOverAndBallSlot(5, true);
    expect(finalLegalSlot.over).toBe(1);
    expect(finalLegalSlot.ballInOver).toBe(6);
    expect(finalLegalSlot.nextLegalBalls).toBe(6);
    expect(finalLegalSlot.completesOver).toBe(true);
  });

  it('computes current and required run rates accurately', () => {
    expect(calculateRunRate(0, 0)).toBe(0);
    expect(calculateRunRate(18, 12)).toBe(9);
    expect(calculateRequiredRunRate(50, 20, 12, 5)).toBe(10);
    expect(calculateRequiredRunRate(null, 20, 12, 5)).toBeNull();
  });

  it('formats ball pill labels cleanly', () => {
    expect(
      formatBallPillLabel({
        isWicket: true,
        extraType: 'none',
        runsBatter: 0,
        extras: 0,
      }),
    ).toBe('W');
    expect(
      formatBallPillLabel({
        isWicket: false,
        extraType: 'wide',
        runsBatter: 0,
        extras: 1,
      }),
    ).toBe('1Wd');
  });

  it('classifies over buckets and awards 10 / 3 / 0 points', () => {
    expect(classifyRunsBucket(0)).toBe('0-5');
    expect(classifyRunsBucket(5)).toBe('0-5');
    expect(classifyRunsBucket(6)).toBe('6-10');
    expect(classifyRunsBucket(10)).toBe('6-10');
    expect(classifyRunsBucket(11)).toBe('11+');

    expect(scorePrediction('0-5', '0-5')).toBe(10);
    expect(scorePrediction('0-5', '6-10')).toBe(3);
    expect(scorePrediction('0-5', '11+')).toBe(0);
    expect(scorePrediction('6-10', '11+')).toBe(3);
    expect(scorePrediction('11+', '11+')).toBe(10);
  });

  it('locks predictions once an over starts', () => {
    expect(
      checkOverLock({
        matchStatus: 'live',
        currentInnings: 1,
        highestStartedOverInInnings: 2,
        oversLimit: 5,
        targetInnings: 1,
        targetOver: 2,
      }).locked,
    ).toBe(true);

    expect(
      checkOverLock({
        matchStatus: 'live',
        currentInnings: 1,
        highestStartedOverInInnings: 2,
        oversLimit: 5,
        targetInnings: 1,
        targetOver: 3,
      }).locked,
    ).toBe(false);
  });
});
