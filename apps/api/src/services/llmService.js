import { env } from '../config/env.js';
import { pool } from '../db/pool.js';
import { calculateRunRate, formatOvers } from './cricketMath.js';

const resolvedModelCache = {
  gemini: null,
  groq: null,
};

async function discoverGeminiModel(apiKey) {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
  );
  if (!res.ok) return null;
  const data = await res.json();
  const candidates = (data.models || []).filter(
    (m) =>
      Array.isArray(m.supportedGenerationMethods) &&
      m.supportedGenerationMethods.includes('generateContent') &&
      /gemini/i.test(m.name),
  );
  const preferred =
    candidates.find((m) => /flash-lite/i.test(m.name)) ||
    candidates.find((m) => /flash/i.test(m.name)) ||
    candidates[0];
  return preferred ? preferred.name.replace(/^models\//, '') : null;
}

async function discoverGroqModel(apiKey) {
  const res = await fetch('https://api.groq.com/openai/v1/models', {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!res.ok) return null;
  const data = await res.json();
  const candidates = (data.data || []).filter(
    (m) => m.id && !/whisper|guard|tts|audio/i.test(m.id),
  );
  const preferred =
    candidates.find((m) => /llama-3\.1-8b|llama-3\.3-70b|llama/i.test(m.id)) ||
    candidates[0];
  return preferred ? preferred.id : null;
}

async function requestGemini(model, systemPrompt, userPrompt, temperature, signal) {
  const cleanModel = model.replace(/^models\//, '');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    cleanModel,
  )}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;

  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: {
        temperature,
        maxOutputTokens: 256,
      },
    }),
  });
}

async function requestGroq(model, systemPrompt, userPrompt, temperature, signal) {
  return fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.GROQ_API_KEY}`,
    },
    signal,
    body: JSON.stringify({
      model,
      temperature,
      max_tokens: 256,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });
}

/**
 * Calls Gemini or Groq using native fetch with a strict timeout, auto-discovering
 * an active model if a configured model ID is deprecated/404, and failing over
 * automatically between providers if both keys exist.
 */
async function callProvider(provider, systemPrompt, userPrompt, temperature = 0.2) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), env.LLM_TIMEOUT_MS);

  try {
    if (provider === 'gemini' && env.GEMINI_API_KEY) {
      const initialModel = resolvedModelCache.gemini || env.GEMINI_MODEL;
      let res = await requestGemini(
        initialModel,
        systemPrompt,
        userPrompt,
        temperature,
        controller.signal,
      );

      if (res.status === 404) {
        const discovered = await discoverGeminiModel(env.GEMINI_API_KEY);
        if (discovered && discovered !== initialModel) {
          resolvedModelCache.gemini = discovered;
          console.log(`[llm:gemini] switched to active model: ${discovered}`);
          res = await requestGemini(
            discovered,
            systemPrompt,
            userPrompt,
            temperature,
            controller.signal,
          );
        }
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Gemini HTTP ${res.status} (${errText.slice(0, 120)})`);
      }
      const data = await res.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      if (!text) throw new Error('Empty Gemini response');
      return text;
    }

    if (provider === 'groq' && env.GROQ_API_KEY) {
      const initialModel = resolvedModelCache.groq || env.GROQ_MODEL;
      let res = await requestGroq(
        initialModel,
        systemPrompt,
        userPrompt,
        temperature,
        controller.signal,
      );

      if (res.status === 404) {
        const discovered = await discoverGroqModel(env.GROQ_API_KEY);
        if (discovered && discovered !== initialModel) {
          resolvedModelCache.groq = discovered;
          console.log(`[llm:groq] switched to active model: ${discovered}`);
          res = await requestGroq(
            discovered,
            systemPrompt,
            userPrompt,
            temperature,
            controller.signal,
          );
        }
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Groq HTTP ${res.status} (${errText.slice(0, 120)})`);
      }
      const data = await res.json();
      const text = data?.choices?.[0]?.message?.content?.trim();
      if (!text) throw new Error('Empty Groq response');
      return text;
    }

    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function generateTextWithFallback(systemPrompt, userPrompt, temperature = 0.2) {
  if (env.LLM_PROVIDER === 'none') return null;

  const order =
    env.LLM_PROVIDER === 'gemini' ? ['gemini', 'groq'] : ['groq', 'gemini'];

  for (const provider of order) {
    const hasKey =
      (provider === 'gemini' && Boolean(env.GEMINI_API_KEY)) ||
      (provider === 'groq' && Boolean(env.GROQ_API_KEY));
    if (!hasKey) continue;

    try {
      const out = await callProvider(provider, systemPrompt, userPrompt, temperature);
      if (out) return out;
    } catch (err) {
      console.warn(`[llm:${provider}] fallback triggered:`, err.message);
    }
  }
  return null;
}

/**
 * Deterministic ball commentary built strictly from the ball's verified data.
 */
export function fallbackBallCommentary(ball) {
  const scoreTag = `${ball.battingTeam} ${ball.totalRuns}/${ball.totalWickets} (${ball.overs})`;
  if (ball.isWicket) {
    return `WICKET! ${ball.bowler} removes ${ball.batsman} (${ball.wicketType || 'out'})! ${scoreTag}.`;
  }
  if (ball.extraType === 'wide') {
    return `Wide ball from ${ball.bowler}, ${ball.extras} extra run added. ${scoreTag}.`;
  }
  if (ball.extraType === 'noball') {
    return `No-ball by ${ball.bowler}! ${ball.batsman} takes ${ball.runsBatter} off it. ${scoreTag}.`;
  }
  if (ball.runsBatter === 6) {
    return `MASSIVE SIX! ${ball.batsman} launches ${ball.bowler} over the ropes! ${scoreTag}.`;
  }
  if (ball.runsBatter === 4) {
    return `CRACKING FOUR! ${ball.batsman} finds the boundary off ${ball.bowler}. ${scoreTag}.`;
  }
  if (ball.runsBatter === 0) {
    return `Tight dot ball from ${ball.bowler} to ${ball.batsman}. ${scoreTag}.`;
  }
  return `${ball.batsman} nudges ${ball.bowler} for ${ball.runsBatter} ${
    ball.runsBatter === 1 ? 'run' : 'runs'
  }. ${scoreTag}.`;
}

/**
 * M6a: Generates a single line of commentary strictly from the ball payload.
 */
export async function generateBallCommentary(ball) {
  const ballFact = {
    over: `${ball.over - 1}.${ball.ballInOver}`,
    batsman: ball.batsman,
    bowler: ball.bowler,
    runsBatter: ball.runsBatter,
    extras: ball.extras,
    extraType: ball.extraType,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    score: `${ball.battingTeam} ${ball.totalRuns}/${ball.totalWickets} in ${ball.overs} overs`,
  };

  const systemPrompt =
    'You are a crisp cricket commentator. Write ONE energetic sentence (max 22 words) describing ONLY the provided JSON ball event. Never invent players, speeds, shot locations, or numbers not in the JSON.';

  const aiLine = await generateTextWithFallback(
    systemPrompt,
    JSON.stringify(ballFact),
    0.3,
  );
  if (!aiLine) return fallbackBallCommentary(ball);
  return aiLine.replace(/\s+/g, ' ').trim();
}

const ABUSIVE_PATTERN =
  /\b(fuck|fucking|shit|bitch|asshole|bastard|dick|cunt|slut|whore|idiot|moron|stupid|dumbass|retard|kill yourself|kys|die|hate you|chutiya|madarchod|behenchod|bhosdike|harami|kamina|gandu|randi)\b/i;

/**
 * M5: Moderates fan chat using a fast deterministic slur/abuse check followed
 * by an LLM safety classification when configured.
 */
export async function moderateChatMessage(text) {
  if (ABUSIVE_PATTERN.test(text)) {
    return { allowed: false, reason: 'Message contains abusive or offensive language.' };
  }

  const hasAnyKey = Boolean(env.GEMINI_API_KEY || env.GROQ_API_KEY);
  if (!hasAnyKey || env.LLM_PROVIDER === 'none') {
    return { allowed: true };
  }

  const systemPrompt =
    'You are a strict chat moderator for a family-friendly live cricket chat. Reply with ONLY "ALLOW" or "BLOCK" (no explanation). Block hate speech, slurs, harassment, threats, explicit sexual content, or severe personal insults. Allow normal sports banter like "what a six", "bowler got smashed", or "come on India".';

  const verdict = await generateTextWithFallback(
    systemPrompt,
    `Message: ${JSON.stringify(text)}`,
    0,
  );

  if (verdict && verdict.toUpperCase().startsWith('BLOCK')) {
    return { allowed: false, reason: 'Message flagged by AI moderation for abuse.' };
  }

  return { allowed: true };
}

/**
 * Builds verified, deterministic match statistics directly from PostgreSQL
 * for the active match cycle so the LLM never invents or guesses numbers.
 */
export async function buildGroundedMatchStats(matchId, specificCycle = null) {
  const matchRes = await pool.query('SELECT * FROM matches WHERE id = $1', [
    matchId,
  ]);
  if (matchRes.rowCount === 0) return null;
  const match = matchRes.rows[0];
  const cycle = specificCycle ?? match.cycle;

  const ballsRes = await pool.query(
    `SELECT * FROM balls
     WHERE match_id = $1 AND cycle = $2
     ORDER BY seq ASC`,
    [matchId, cycle],
  );
  const balls = ballsRes.rows;

  const inningsStats = {};

  for (const inn of [1, 2]) {
    const innBalls = balls.filter((b) => b.innings === inn);
    if (innBalls.length === 0) continue;

    const battersMap = new Map();
    const bowlersMap = new Map();
    const fallOfWickets = [];

    for (const b of innBalls) {
      if (!battersMap.has(b.batsman)) {
        battersMap.set(b.batsman, {
          name: b.batsman,
          runs: 0,
          ballsFaced: 0,
          fours: 0,
          sixes: 0,
          out: false,
          dismissal: null,
        });
      }
      const bat = battersMap.get(b.batsman);
      bat.runs += b.runs_batter;
      if (b.extra_type !== 'wide') {
        bat.ballsFaced += 1;
      }
      if (b.runs_batter === 4) bat.fours += 1;
      if (b.runs_batter === 6) bat.sixes += 1;
      if (b.is_wicket) {
        bat.out = true;
        bat.dismissal = `${b.wicket_type || 'out'} (b ${b.bowler})`;
        fallOfWickets.push({
          score: `${b.total_runs}/${b.total_wickets}`,
          over: formatOvers(b.legal_balls),
          batsman: b.dismissed_player || b.batsman,
        });
      }

      if (!bowlersMap.has(b.bowler)) {
        bowlersMap.set(b.bowler, {
          name: b.bowler,
          legalBalls: 0,
          runsConceded: 0,
          wickets: 0,
          wides: 0,
          noBalls: 0,
        });
      }
      const bowl = bowlersMap.get(b.bowler);
      if (b.is_legal) bowl.legalBalls += 1;
      if (b.extra_type !== 'bye' && b.extra_type !== 'legbye') {
        bowl.runsConceded += b.runs_batter + b.extras;
      }
      if (b.extra_type === 'wide') bowl.wides += 1;
      if (b.extra_type === 'noball') bowl.noBalls += 1;
      if (b.is_wicket && b.wicket_type !== 'run out') {
        bowl.wickets += 1;
      }
    }

    const lastBall = innBalls[innBalls.length - 1];
    const batting = [...battersMap.values()].map((bat) => ({
      ...bat,
      strikeRate:
        bat.ballsFaced > 0
          ? Number(((bat.runs * 100) / bat.ballsFaced).toFixed(1))
          : 0,
    }));
    const bowling = [...bowlersMap.values()].map((bowl) => ({
      name: bowl.name,
      overs: formatOvers(bowl.legalBalls),
      runsConceded: bowl.runsConceded,
      wickets: bowl.wickets,
      economy: calculateRunRate(bowl.runsConceded, bowl.legalBalls),
      wides: bowl.wides,
      noBalls: bowl.noBalls,
    }));

    const topScorer =
      [...batting].sort(
        (a, b) => b.runs - a.runs || a.ballsFaced - b.ballsFaced,
      )[0] ?? null;
    const topWicketTaker =
      [...bowling].sort(
        (a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded,
      )[0] ?? null;

    inningsStats[`innings${inn}`] = {
      battingTeam: lastBall.batting_team,
      bowlingTeam: lastBall.bowling_team,
      totalRuns: lastBall.total_runs,
      totalWickets: lastBall.total_wickets,
      overs: formatOvers(lastBall.legal_balls),
      runRate: calculateRunRate(lastBall.total_runs, lastBall.legal_balls),
      topScorer,
      topWicketTaker,
      batting,
      bowling,
      fallOfWickets,
    };
  }

  return {
    matchId: match.id,
    title: match.title,
    teamA: match.team_a,
    teamB: match.team_b,
    status: match.status,
    currentInnings: match.innings,
    oversLimit: match.overs_limit,
    target: match.target,
    cycle,
    totalDeliveriesRecorded: balls.length,
    ...inningsStats,
    recentBalls: balls.slice(-8).map((b) => ({
      seq: b.seq,
      innings: b.innings,
      over: `${b.over_number - 1}.${b.ball_in_over}`,
      batsman: b.batsman,
      bowler: b.bowler,
      runsBatter: b.runs_batter,
      extras: b.extras,
      extraType: b.extra_type,
      isWicket: b.is_wicket,
      score: `${b.total_runs}/${b.total_wickets}`,
    })),
  };
}

export function deterministicAnswer(question, stats) {
  if (!stats || stats.totalDeliveriesRecorded === 0) {
    return "I don't have enough data to answer that yet — no balls have been bowled in the current match cycle.";
  }

  const q = question.toLowerCase();
  const activeInn =
    stats[`innings${stats.currentInnings}`] || stats.innings1 || stats.innings2;

  const allBatters = [
    ...(stats.innings1?.batting ?? []).map((b) => ({
      ...b,
      team: stats.innings1.battingTeam,
    })),
    ...(stats.innings2?.batting ?? []).map((b) => ({
      ...b,
      team: stats.innings2.battingTeam,
    })),
  ];
  const allBowlers = [
    ...(stats.innings1?.bowling ?? []).map((b) => ({
      ...b,
      team: stats.innings1.bowlingTeam,
    })),
    ...(stats.innings2?.bowling ?? []).map((b) => ({
      ...b,
      team: stats.innings2.bowlingTeam,
    })),
  ];

  if (
    /\b(weather|rain|stadium|pitch|umpire|toss|career|ipl|world cup|predict|who will win|odds|salary|age)\b/.test(
      q,
    )
  ) {
    return 'I cannot answer that because the stored match data only tracks live ball-by-ball deliveries, scores, batting, and bowling figures for this match.';
  }

  if (/\b(top scorer|highest run|most runs|leading scorer)\b/.test(q)) {
    const top = [...allBatters].sort(
      (a, b) => b.runs - a.runs || a.ballsFaced - b.ballsFaced,
    )[0];
    if (!top) return 'No batting records exist yet in the current match data.';
    return `The top scorer so far is ${top.name} (${top.team}) with ${top.runs} runs off ${top.ballsFaced} balls (${top.fours} fours, ${top.sixes} sixes, SR ${top.strikeRate}).`;
  }

  if (/\b(most wickets|top bowler|best bowler|leading wicket)\b/.test(q)) {
    const top = [...allBowlers].sort(
      (a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded,
    )[0];
    if (!top) return 'No bowling records exist yet in the current match data.';
    return `The leading wicket-taker so far is ${top.name} (${top.team}) with ${top.wickets} wicket(s) for ${top.runsConceded} runs in ${top.overs} overs (economy ${top.economy}).`;
  }

  if (/\b(score|run rate|overs|target|status)\b/.test(q)) {
    const parts = [];
    if (stats.innings1) {
      parts.push(
        `${stats.innings1.battingTeam}: ${stats.innings1.totalRuns}/${stats.innings1.totalWickets} in ${stats.innings1.overs} overs (RR ${stats.innings1.runRate})`,
      );
    }
    if (stats.innings2) {
      parts.push(
        `${stats.innings2.battingTeam}: ${stats.innings2.totalRuns}/${stats.innings2.totalWickets} in ${stats.innings2.overs} overs (RR ${stats.innings2.runRate})`,
      );
    }
    if (stats.target) parts.push(`Target: ${stats.target}`);
    return parts.join(' | ');
  }

  if (activeInn) {
    return `Based on the stored match data: ${activeInn.battingTeam} is ${activeInn.totalRuns}/${activeInn.totalWickets} in ${activeInn.overs} overs (RR ${activeInn.runRate}). Ask about top scorer, best bowler, or current score for specific figures.`;
  }

  return 'I cannot answer that from the available match data.';
}

/**
 * M6b: Grounded "Ask the match" endpoint logic.
 * Computes exact SQL/service stats first and forces the LLM to use ONLY those facts
 * or refuse when the dataset cannot answer.
 */
export async function answerMatchQuestion(matchId, question) {
  const stats = await buildGroundedMatchStats(matchId);
  if (!stats) {
    return 'Match not found.';
  }
  if (stats.totalDeliveriesRecorded === 0) {
    return "I don't have any ball-by-ball data for this match cycle yet, so I cannot answer match stats questions right now.";
  }

  const systemPrompt = [
    'You are Krikbuzz AI, a strictly grounded cricket match analyst.',
    'RULES:',
    '1. Answer ONLY using the exact facts and numbers in the MATCH_DATA JSON below.',
    '2. NEVER invent, estimate, or extrapolate any number, player, weather, toss, career stat, or future outcome.',
    '3. If the question cannot be answered from MATCH_DATA JSON (for example weather, umpires, career stats, who will win, or players not in MATCH_DATA), clearly refuse by saying: "I cannot answer that from the stored match data."',
    '4. Keep answers concise (1 to 3 sentences) and cite exact figures from MATCH_DATA.',
  ].join('\n');

  const userPrompt = `MATCH_DATA:\n${JSON.stringify(stats)}\n\nQUESTION: ${question}`;
  const aiAnswer = await generateTextWithFallback(systemPrompt, userPrompt, 0);

  if (!aiAnswer) {
    return deterministicAnswer(question, stats);
  }
  return aiAnswer;
}

/**
 * G2: Generates 3 factual highlights when an innings finishes.
 */
export async function generateInningsSummary(matchId, cycle, innings) {
  const stats = await buildGroundedMatchStats(matchId, cycle);
  const inn = stats?.[`innings${innings}`];
  if (!inn) {
    return ['Innings concluded.'];
  }

  const fallbackHighlights = [
    `${inn.battingTeam} posted ${inn.totalRuns}/${inn.totalWickets} in ${inn.overs} overs at a run rate of ${inn.runRate}.`,
    inn.topScorer
      ? `Top batter: ${inn.topScorer.name} scored ${inn.topScorer.runs} off ${inn.topScorer.ballsFaced} balls.`
      : `${inn.battingTeam} innings completed.`,
    inn.topWicketTaker
      ? `Top bowler: ${inn.topWicketTaker.name} took ${inn.topWicketTaker.wickets} wicket(s) for ${inn.topWicketTaker.runsConceded} runs.`
      : `${inn.bowlingTeam} completed their bowling spell.`,
  ];

  const systemPrompt =
    'Summarize this completed cricket innings in EXACTLY 3 concise bullet points (separated by newlines, starting each with "- "). Use ONLY facts and numbers in the JSON. Never invent anything.';

  const raw = await generateTextWithFallback(
    systemPrompt,
    JSON.stringify(inn),
    0.1,
  );
  if (!raw) return fallbackHighlights;

  const lines = raw
    .split('\n')
    .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter(Boolean)
    .slice(0, 3);

  return lines.length === 3 ? lines : fallbackHighlights;
}
