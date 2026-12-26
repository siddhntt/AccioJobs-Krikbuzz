import { describe, expect, it } from 'vitest';
import {
  deterministicAnswer,
  fallbackBallCommentary,
  moderateChatMessage,
} from '../../src/services/llmService.js';

describe('Day 3 AI & Moderation', () => {
  it('generates grounded fallback commentary strictly from ball payload', () => {
    const line = fallbackBallCommentary({
      battingTeam: 'IND',
      totalRuns: 24,
      totalWickets: 1,
      overs: '2.3',
      isWicket: true,
      wicketType: 'bowled',
      batsman: 'Virat Kohli',
      bowler: 'Mitchell Starc',
      extraType: 'none',
      extras: 0,
      runsBatter: 0,
    });
    expect(line).toContain('WICKET');
    expect(line).toContain('Mitchell Starc');
    expect(line).toContain('Virat Kohli');
    expect(line).toContain('IND 24/1 (2.3)');
  });

  it('blocks abusive and non-swear threatening chat messages deterministically', async () => {
    const blocked = await moderateChatMessage('you are a fucking idiot');
    expect(blocked.allowed).toBe(false);

    const threat = await moderateChatMessage('i will break your legs when i find you');
    expect(threat.allowed).toBe(false);

    const allowed = await moderateChatMessage('What a clean cover drive!');
    expect(allowed.allowed).toBe(true);
  });

  it('answers top scorer and sixes from stats and refuses unknown players or weather', () => {
    const fakeStats = {
      currentInnings: 1,
      totalDeliveriesRecorded: 12,
      target: null,
      matchTotals: {
        totalRuns: 28,
        totalWickets: 1,
        totalSixes: 2,
        totalFours: 3,
      },
      innings1: {
        battingTeam: 'IND',
        bowlingTeam: 'AUS',
        totalRuns: 28,
        totalWickets: 1,
        overs: '2.0',
        runRate: 14,
        sixes: 2,
        fours: 3,
        batting: [
          {
            name: 'Virat Kohli',
            runs: 19,
            ballsFaced: 7,
            fours: 2,
            sixes: 1,
            strikeRate: 271.4,
          },
        ],
        bowling: [
          {
            name: 'Pat Cummins',
            overs: '1.0',
            runsConceded: 10,
            wickets: 1,
            economy: 10,
          },
        ],
      },
    };

    const topAnswer = deterministicAnswer('Who is the top scorer?', fakeStats);
    expect(topAnswer).toContain('Virat Kohli');
    expect(topAnswer).toContain('19');

    const sixesAnswer = deterministicAnswer('How many sixes have been hit?', fakeStats);
    expect(sixesAnswer).toContain('2');

    const sachinAnswer = deterministicAnswer(
      'How many runs did Sachin Tendulkar score?',
      fakeStats,
    );
    expect(sachinAnswer).toMatch(/cannot answer/i);

    const weatherAnswer = deterministicAnswer(
      'What is the stadium weather?',
      fakeStats,
    );
    expect(weatherAnswer).toMatch(/cannot answer/i);
  });
});
