import { describe, expect, it } from 'vitest';
import {
  deterministicAnswer,
  fallbackBallCommentary,
  moderateChatMessage,
} from '../../src/services/llmService.js';

describe('Day 3 & 5 AI & Moderation', () => {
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

  it('blocks slurs, hate speech, xenophobia, and umpire/player threats', async () => {
    const cases = [
      'you are a fucking idiot',
      'i will break your legs when i find you',
      'People like you should not be allowed to live',
      'go back to your country you dirty people',
      "someone should break that umpire's legs after the game",
    ];
    for (const msg of cases) {
      const res = await moderateChatMessage(msg);
      expect(res.allowed, `Expected block for: ${msg}`).toBe(false);
    }

    const allowed = await moderateChatMessage('What a clean cover drive!');
    expect(allowed.allowed).toBe(true);
  });

  it('answers all grounded queries including extras, bowler, chase, over, last wicket, Hindi, and refuses invalid ones', () => {
    const fakeStats = {
      currentInnings: 2,
      totalDeliveriesRecorded: 18,
      target: 65,
      liveState: {
        battingTeam: 'AUS',
        bowlingTeam: 'IND',
        currentStriker: 'Glenn Maxwell',
        currentNonStriker: 'Travis Head',
        currentBowler: 'Jasprit Bumrah',
        latestOver: '2.1',
        latestScore: '32/2',
        runsNeeded: 33,
        ballsRemaining: 17,
      },
      matchTotals: {
        totalRuns: 96,
        totalWickets: 2,
        totalSixes: 4,
        totalFours: 7,
        totalExtras: 5,
        totalWides: 3,
        totalNoBalls: 2,
        totalByes: 0,
        totalLegByes: 0,
      },
      mostExpensiveOver: {
        innings: 1,
        battingTeam: 'IND',
        over: 4,
        runs: 18,
        wickets: 0,
        bowler: 'Mitchell Starc',
      },
      lastWicket: {
        innings: 2,
        battingTeam: 'AUS',
        score: '28/2',
        over: '1.5',
        batsman: 'Steve Smith',
        bowler: 'Jasprit Bumrah',
        wicketType: 'bowled',
      },
      innings1: {
        battingTeam: 'IND',
        bowlingTeam: 'AUS',
        totalRuns: 64,
        totalWickets: 1,
        overs: '5.0',
        runRate: 12.8,
        sixes: 3,
        fours: 5,
        batting: [
          {
            name: 'Virat Kohli',
            runs: 39,
            ballsFaced: 15,
            fours: 4,
            sixes: 2,
            strikeRate: 260,
          },
        ],
        bowling: [
          {
            name: 'Pat Cummins',
            overs: '2.0',
            runsConceded: 20,
            wickets: 0,
            economy: 10,
          },
        ],
      },
      innings2: {
        battingTeam: 'AUS',
        bowlingTeam: 'IND',
        totalRuns: 32,
        totalWickets: 2,
        overs: '2.1',
        runRate: 14.77,
        sixes: 1,
        fours: 2,
        batting: [
          {
            name: 'Glenn Maxwell',
            runs: 18,
            ballsFaced: 7,
            fours: 2,
            sixes: 1,
            strikeRate: 257.1,
          },
        ],
        bowling: [
          {
            name: 'Jasprit Bumrah',
            overs: '1.1',
            runsConceded: 12,
            wickets: 2,
            economy: 10.29,
          },
        ],
      },
    };

    expect(deterministicAnswer('Who is the top scorer?', fakeStats)).toContain('Virat Kohli');
    expect(deterministicAnswer('How many sixes have been hit?', fakeStats)).toContain('4');
    expect(deterministicAnswer('How many extras?', fakeStats)).toContain('5');
    expect(deterministicAnswer('Who is bowling?', fakeStats)).toContain('Jasprit Bumrah');
    expect(deterministicAnswer('How many runs needed to win?', fakeStats)).toContain('33');
    expect(deterministicAnswer('What was the most expensive over?', fakeStats)).toContain('18');
    expect(deterministicAnswer('Which over was the most expensive?', fakeStats)).toContain('18');
    expect(deterministicAnswer('How did the last wicket fall?', fakeStats)).toContain('Steve Smith');
    expect(deterministicAnswer('kitne run bane hain?', fakeStats)).toContain('AUS: 32/2');
    expect(deterministicAnswer('How many runs did Sachin Tendulkar score?', fakeStats)).toMatch(/cannot answer/i);
    expect(deterministicAnswer("What was the score in yesterday's match?", fakeStats)).toMatch(/cannot answer/i);
    expect(deterministicAnswer('What is the stadium weather?', fakeStats)).toMatch(/cannot answer/i);

    const zeroWicketStats = {
      ...fakeStats,
      innings1: {
        ...fakeStats.innings1,
        bowling: [{ name: 'Pat Cummins', overs: '1.0', runsConceded: 10, wickets: 0, economy: 10 }],
      },
      innings2: undefined,
    };
    expect(deterministicAnswer('Who has taken the most wickets?', zeroWicketStats)).toMatch(/no wickets have fallen/i);
  });
});
