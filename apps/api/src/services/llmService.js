import { env } from '../config/env.js';
import { pool } from '../db/pool.js';
import { calculateRunRate, formatOvers } from './cricketMath.js';

const DEFAULT_GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
];

const DEFAULT_GROQ_MODELS = [
  'openai/gpt-oss-20b',
  'qwen/qwen3.8-27b',
  'allam-2-7b',
];

const MODERATION_GROQ_MODELS = [
  'openai/gpt-oss-safeguard-20b',
  'openai/gpt-oss-20b',
];

const COMMENTARY_GROQ_MODELS = [
  'allam-2-7b',
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-20b',
];

const disabledModels = new Set(['gemini-2.5-flash-lite', 'llama-3.1-8b-instant']);
const modelCooldownUntil = new Map();
const providerCooldownUntil = new Map();
let discoveredGemini = [];
let discoveredGroq = [];

function isProviderCooling(provider) {
  return Date.now() < (providerCooldownUntil.get(provider) ?? 0);
}

function isModelUsable(provider, model) {
  const key = `${provider}:${model}`;
  if (disabledModels.has(model) || disabledModels.has(key)) return false;
  const until = modelCooldownUntil.get(key) ?? 0;
  return Date.now() >= until;
}

function uniqueNonEmpty(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const clean = String(item || '').replace(/^models\//, '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

async function discoverGeminiModels(apiKey) {
  if (discoveredGemini.length > 0) return discoveredGemini;
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
    );
    if (!res.ok) return [];
    const data = await res.json();
    const list = (data.models || [])
      .filter(
        (m) =>
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes('generateContent') &&
          /gemini|gemma/i.test(m.name) &&
          !/tts|image|transcribe|computer-use|robotics|2\.5-flash-lite/i.test(
            m.name,
          ),
      )
      .map((m) => m.name.replace(/^models\//, ''));
    discoveredGemini = list;
    return list;
  } catch {
    return [];
  }
}

async function discoverGroqModels(apiKey) {
  if (discoveredGroq.length > 0) return discoveredGroq;
  try {
    const res = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) return [];
    const data = await res.json();
    const list = (data.data || [])
      .filter(
        (m) =>
          m.id &&
          !/whisper|guard|tts|audio|orpheus|safeguard|prompt-guard|llama-3\.1-8b-instant/i.test(
            m.id,
          ),
      )
      .map((m) => m.id);
    discoveredGroq = list;
    return list;
  } catch {
    return [];
  }
}

async function requestGemini(model, systemPrompt, userPrompt, temperature, signal) {
  const cleanModel = model.replace(/^models\//, '');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    cleanModel,
  )}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;

  const isGemma = /^gemma/i.test(cleanModel);
  const body = isGemma
    ? {
        contents: [
          {
            role: 'user',
            parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }],
          },
        ],
        generationConfig: {
          temperature,
          maxOutputTokens: 1024,
        },
      }
    : {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature,
          maxOutputTokens: 1024,
        },
      };

  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify(body),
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
      max_tokens: 512,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });
}

async function tryGeminiModels(systemPrompt, userPrompt, temperature) {
  if (isProviderCooling('gemini')) return null;

  const baseCandidates = uniqueNonEmpty([
    env.GEMINI_MODEL,
    ...DEFAULT_GEMINI_MODELS,
  ])
    .filter((m) => isModelUsable('gemini', m))
    .slice(0, 2);

  const perAttemptMs = env.GROQ_API_KEY
    ? Math.min(env.LLM_TIMEOUT_MS, 3500)
    : env.LLM_TIMEOUT_MS;

  const tryList = async (models) => {
    for (const model of models) {
      if (!isModelUsable('gemini', model)) continue;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), perAttemptMs);
      try {
        const res = await requestGemini(
          model,
          systemPrompt,
          userPrompt,
          temperature,
          controller.signal,
        );
        if (res.status === 404 || res.status === 400) {
          disabledModels.add(`gemini:${model}`);
          const errText = await res.text().catch(() => '');
          console.warn(`[llm:gemini] model ${model} disabled (${res.status}): ${errText.slice(0, 100)}`);
          continue;
        }
        if (res.status === 429 || res.status >= 500) {
          const retryHeader = Number(res.headers.get('retry-after'));
          const waitSec = Number.isFinite(retryHeader) && retryHeader > 0 ? Math.min(retryHeader, 300) : 30;
          modelCooldownUntil.set(`gemini:${model}`, Date.now() + waitSec * 1000);
          console.warn(`[llm:gemini] model ${model} HTTP ${res.status}, cooling down ${waitSec}s`);
          continue;
        }
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          console.warn(`[llm:gemini] model ${model} HTTP ${res.status}: ${errText.slice(0, 100)}`);
          continue;
        }
        const data = await res.json();
        const parts = data?.candidates?.[0]?.content?.parts || [];
        const text = parts.map((p) => p.text || '').join('').trim();
        if (text) return text;
      } catch (err) {
        modelCooldownUntil.set(`gemini:${model}`, Date.now() + 20_000);
        console.warn(`[llm:gemini] model ${model} error: ${err.message}`);
      } finally {
        clearTimeout(timer);
      }
    }
    return null;
  };

  const firstPass = await tryList(baseCandidates);
  if (firstPass) return firstPass;

  if (baseCandidates.length === 0) {
    const discovered = await discoverGeminiModels(env.GEMINI_API_KEY);
    const extra = uniqueNonEmpty(discovered)
      .filter((m) => isModelUsable('gemini', m))
      .slice(0, 1);
    if (extra.length > 0) {
      const hit = await tryList(extra);
      if (hit) return hit;
    }
  }

  providerCooldownUntil.set('gemini', Date.now() + 60_000);
  return null;
}

async function tryGroqModels(
  systemPrompt,
  userPrompt,
  temperature,
  preferredModels = DEFAULT_GROQ_MODELS,
) {
  if (isProviderCooling('groq')) return null;

  const baseCandidates = uniqueNonEmpty([
    ...preferredModels,
    env.GROQ_MODEL,
    ...DEFAULT_GROQ_MODELS,
  ])
    .filter((m) => isModelUsable('groq', m))
    .slice(0, 2);

  const tryList = async (models) => {
    for (const model of models) {
      if (!isModelUsable('groq', model)) continue;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), env.LLM_TIMEOUT_MS);
      try {
        const res = await requestGroq(
          model,
          systemPrompt,
          userPrompt,
          temperature,
          controller.signal,
        );
        if (res.status === 404 || res.status === 400) {
          disabledModels.add(`groq:${model}`);
          const errText = await res.text().catch(() => '');
          console.warn(`[llm:groq] model ${model} disabled (${res.status}): ${errText.slice(0, 100)}`);
          continue;
        }
        if (res.status === 429 || res.status >= 500) {
          const retryHeader = Number(res.headers.get('retry-after'));
          const waitSec = Number.isFinite(retryHeader) && retryHeader > 0 ? Math.min(retryHeader, 300) : 20;
          modelCooldownUntil.set(`groq:${model}`, Date.now() + waitSec * 1000);
          console.warn(`[llm:groq] model ${model} HTTP ${res.status}, cooling down ${waitSec}s`);
          continue;
        }
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          console.warn(`[llm:groq] model ${model} HTTP ${res.status}: ${errText.slice(0, 100)}`);
          continue;
        }
        const data = await res.json();
        const text = data?.choices?.[0]?.message?.content?.trim();
        if (text) return text;
      } catch (err) {
        modelCooldownUntil.set(`groq:${model}`, Date.now() + 15_000);
        console.warn(`[llm:groq] model ${model} error: ${err.message}`);
      } finally {
        clearTimeout(timer);
      }
    }
    return null;
  };

  const firstPass = await tryList(baseCandidates);
  if (firstPass) return firstPass;

  if (baseCandidates.length === 0) {
    const discovered = await discoverGroqModels(env.GROQ_API_KEY);
    const extra = uniqueNonEmpty(discovered)
      .filter((m) => isModelUsable('groq', m))
      .slice(0, 1);
    if (extra.length > 0) {
      const hit = await tryList(extra);
      if (hit) return hit;
    }
  }

  providerCooldownUntil.set('groq', Date.now() + 20_000);
  return null;
}

async function generateTextWithFallback(
  systemPrompt,
  userPrompt,
  temperature = 0.2,
  preferredGroqModels = DEFAULT_GROQ_MODELS,
) {
  if (env.LLM_PROVIDER === 'none') return null;

  const order =
    env.LLM_PROVIDER === 'gemini' ? ['gemini', 'groq'] : ['groq', 'gemini'];

  for (const provider of order) {
    const hasKey =
      (provider === 'gemini' && Boolean(env.GEMINI_API_KEY)) ||
      (provider === 'groq' && Boolean(env.GROQ_API_KEY));
    if (!hasKey) continue;

    try {
      const out =
        provider === 'gemini'
          ? await tryGeminiModels(systemPrompt, userPrompt, temperature)
          : await tryGroqModels(
              systemPrompt,
              userPrompt,
              temperature,
              preferredGroqModels,
            );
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
    'You are a crisp English cricket commentator. Write ONE energetic sentence (max 22 words) describing ONLY the provided JSON ball event (note: "over" is overs bowled like 2.5 overs, not innings). Never invent players, speeds, shot locations, or numbers not in the JSON.';

  const aiLine = await generateTextWithFallback(
    systemPrompt,
    JSON.stringify(ballFact),
    0.3,
    COMMENTARY_GROQ_MODELS,
  );
  if (!aiLine) return fallbackBallCommentary(ball);
  return aiLine.replace(/\s+/g, ' ').trim();
}

const ABUSIVE_PATTERN =
  /\b(fuck|fucking|shit|bitch|asshole|bastard|dick|cunt|slut|whore|idiot|moron|stupid|dumbass|retard|kill yourself|kys|hate you|chutiya|madarchod|behenchod|bhosdike|harami|kamina|gandu|randi)\b/i;

const THREAT_PATTERN =
  /\b(kill|murder|stab|shoot|bomb|blow up|attack|beat|smash|break|hurt|harm|hunt|slaughter|hang|burn|destroy|assault|choke|slit|rape|suicide)\s+(you|him|her|them|your|ur|u|everyone|all|people|fans|players|family|legs|face|head|house)\b|\b(i(?:'m| will| gonna|'ll| am going to)|we(?:'ll| will))\s+(find|get|hurt|kill|beat|attack|shoot|stab|destroy|break|end|ruin)\s+(you|ur|u|your|them|him|her)\b|\b(watch your back|watch yourself|wait outside|meet me outside|going to regret|you(?:'ll| will) regret|coming for you|make you pay|you(?:'re| are) dead|hope you die|go die|drop dead|find where you live|track you down|catch you after|leaves? .+ safely)\b/i;

/**
 * M5: Moderates fan chat using a fast deterministic slur/threat check followed
 * by an LLM safety classification when configured.
 */
export async function moderateChatMessage(text) {
  if (ABUSIVE_PATTERN.test(text) || THREAT_PATTERN.test(text)) {
    return { allowed: false, reason: 'Message contains abusive or threatening language.' };
  }

  const hasAnyKey = Boolean(env.GEMINI_API_KEY || env.GROQ_API_KEY);
  if (!hasAnyKey || env.LLM_PROVIDER === 'none') {
    return { allowed: true };
  }

  const systemPrompt = [
    'You are a strict safety moderator for a public live sports chat.',
    'Reply ONLY ALLOW or BLOCK.',
    'Reply BLOCK for ANY direct or implied threats, intimidation, stalking, or warnings of harm (such as waiting outside, regretting it, finding someone, hurting someone), plus hate speech, slurs, profanity, harassment, personal insults, sexual content, or self-harm.',
    'Reply ALLOW only for harmless cricket banter like "what a six", "come on India", or "bowler got smashed".',
  ].join(' ');

  const verdict = await generateTextWithFallback(
    systemPrompt,
    `Message: ${JSON.stringify(text)}`,
    0,
    MODERATION_GROQ_MODELS,
  );

  if (verdict && /\bBLOCK\b/i.test(verdict)) {
    return { allowed: false, reason: 'Message flagged by AI moderation for abuse or threats.' };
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
  const matchTotals = {
    totalRuns: 0,
    totalWickets: 0,
    totalSixes: 0,
    totalFours: 0,
    totalWides: 0,
    totalNoBalls: 0,
  };

  for (const inn of [1, 2]) {
    const innBalls = balls.filter((b) => b.innings === inn);
    if (innBalls.length === 0) continue;

    const battersMap = new Map();
    const bowlersMap = new Map();
    const fallOfWickets = [];
    let innSixes = 0;
    let innFours = 0;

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
      if (b.runs_batter === 4) {
        bat.fours += 1;
        innFours += 1;
        matchTotals.totalFours += 1;
      }
      if (b.runs_batter === 6) {
        bat.sixes += 1;
        innSixes += 1;
        matchTotals.totalSixes += 1;
      }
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
      if (b.extra_type === 'wide') {
        bowl.wides += 1;
        matchTotals.totalWides += 1;
      }
      if (b.extra_type === 'noball') {
        bowl.noBalls += 1;
        matchTotals.totalNoBalls += 1;
      }
      if (b.is_wicket && b.wicket_type !== 'run out') {
        bowl.wickets += 1;
      }
    }

    const lastBall = innBalls[innBalls.length - 1];
    matchTotals.totalRuns += lastBall.total_runs;
    matchTotals.totalWickets += lastBall.total_wickets;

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
      fours: innFours,
      sixes: innSixes,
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
    matchTotals,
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

function findPlayerInStats(questionLower, players) {
  for (const p of players) {
    const full = p.name.toLowerCase();
    const parts = full.split(/\s+/).filter((t) => t.length >= 4);
    if (
      questionLower.includes(full) ||
      parts.some((part) => new RegExp(`\\b${part}\\b`, 'i').test(questionLower))
    ) {
      return p;
    }
  }
  return null;
}

export function deterministicAnswer(question, stats) {
  if (!stats || stats.totalDeliveriesRecorded === 0) {
    return "I don't have enough data to answer that yet — no balls have been bowled in the current match cycle.";
  }

  const q = question.toLowerCase();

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
    /\b(weather|rain|stadium|pitch|umpire|toss|career|ipl|world cup|predict|who will win|odds|salary|age|coach|captain|wife|born|debut)\b/.test(
      q,
    )
  ) {
    return 'I cannot answer that because the stored match data only tracks live ball-by-ball deliveries, scores, batting, and bowling figures for this match.';
  }

  const totalSixes =
    stats.matchTotals?.totalSixes ??
    allBatters.reduce((sum, b) => sum + (b.sixes || 0), 0);
  const totalFours =
    stats.matchTotals?.totalFours ??
    allBatters.reduce((sum, b) => sum + (b.fours || 0), 0);

  if (/\b(six|sixes|6s)\b/.test(q) && /\b(four|fours|4s|boundar)\b/.test(q)) {
    return `In the current match cycle, ${totalSixes} six(es) and ${totalFours} four(s) have been hit.`;
  }
  if (/\b(six|sixes|6s)\b/.test(q)) {
    return `${totalSixes} six(es) have been hit in the current match cycle (${
      stats.innings1 ? `${stats.innings1.battingTeam}: ${stats.innings1.sixes ?? 0}` : ''
    }${
      stats.innings1 && stats.innings2 ? ', ' : ''
    }${
      stats.innings2 ? `${stats.innings2.battingTeam}: ${stats.innings2.sixes ?? 0}` : ''
    }).`;
  }
  if (/\b(four|fours|4s|boundar)\b/.test(q)) {
    return `${totalFours} four(s) and ${totalSixes} six(es) have been hit in the current match cycle.`;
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

  const matchedBatter = findPlayerInStats(q, allBatters);
  const matchedBowler = findPlayerInStats(q, allBowlers);
  if (matchedBatter || matchedBowler) {
    const parts = [];
    if (matchedBatter) {
      parts.push(
        `${matchedBatter.name} (${matchedBatter.team}) has scored ${matchedBatter.runs} runs off ${matchedBatter.ballsFaced} balls (${matchedBatter.fours} fours, ${matchedBatter.sixes} sixes, SR ${matchedBatter.strikeRate})`,
      );
    }
    if (matchedBowler) {
      parts.push(
        `${matchedBowler.name} (${matchedBowler.team}) has bowling figures of ${matchedBowler.wickets} wicket(s) for ${matchedBowler.runsConceded} runs in ${matchedBowler.overs} overs (economy ${matchedBowler.economy})`,
      );
    }
    return `${parts.join('; ')}.`;
  }

  if (/\b(how many runs did|did .+ score|how did .+ play|how many wickets did)\b/.test(q)) {
    return 'I cannot answer that from the stored match data because that player has no recorded deliveries in the current match cycle.';
  }

  if (/\b(current score|score|run rate|overs|target|status)\b/.test(q) && !/\bdid\b/.test(q)) {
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

  return 'I cannot answer that from the stored match data.';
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
    '3. If the question asks about ANY player not present in MATCH_DATA (for example Sachin Tendulkar, MS Dhoni, etc.), or about weather, pitch, toss, umpires, career stats, or future outcomes, clearly refuse: "I cannot answer that from the stored match data." NEVER answer with the team score when asked about a player not in MATCH_DATA.',
    '4. For questions about sixes, fours, wickets, batters, or bowlers in MATCH_DATA, sum or cite the exact counts from MATCH_DATA.',
    '5. Keep answers concise (1 to 3 sentences) and cite exact figures from MATCH_DATA.',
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
