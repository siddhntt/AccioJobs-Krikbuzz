import { describe, expect, it } from 'vitest';
import {
  calculateRequiredRunRate,
  calculateRunRate,
  formatBallPillLabel,
  formatOvers,
  getOverAndBallSlot,
  isLegalDelivery,
} from '../../src/services/cricketMath.js';

describe('Day 1 cricketMath', () => {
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
});
