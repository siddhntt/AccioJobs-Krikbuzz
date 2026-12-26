import { env } from '../config/env.js';
import { pool } from '../db/pool.js';
import { calculateRunRate, formatOvers } from './cricketMath.js';

const COMMENTARY_GEMINI_MODELS = [
  'gemini-3.1-flash-lite',
  'gemini-3-flash-preview',
  'gemini-3.1-flash-lite-preview',
  'gemini-3.5-flash',
];

const GENERAL_GEMINI_MODELS = [
  'gemini-3.1-flash-lite',
  'gemini-3-flash-preview',
  'gemini-3.1-flash-lite-preview',
  'gemini-3.5-flash',
];

let commentaryTurn = 0;

const ASK_GROQ_MODELS = ['openai/gpt-oss-20b', 'qwen/qwen3.8-27b'];

const MODERATION_GROQ_MODELS = [
  'openai/gpt-oss-safeguard-20b',
  'openai/gpt-oss-20b',
];

const COMMENTARY_GROQ_MODELS = [
  'allam-2-7b',
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-20b',
];

const disabledModels = new Set([
  'gemini-2.5-flash-lite',
  'llama-3.1-8b-instant',
]);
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
          /gemini/i.test(m.name) &&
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
          !/whisper|guard|tts|audio|orpheus|prompt-guard|llama-3\.1-8b-instant/i.test(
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
  const disableThinking = /^gemini-(?:2\.5|3(?:\.[5678])?)-flash(?:-preview)?$/i.test(
    cleanModel,
  );
  const generationConfig = {
    temperature,
    maxOutputTokens: disableThinking ? 256 : 1024,
    ...(disableThinking ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
  };

  const body = isGemma
    ? {
        contents: [
          {
            role: 'user',
            parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }],
          },
        ],
        generationConfig,
      }
    : {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig,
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

async function tryGeminiModels(
  systemPrompt,
  userPrompt,
  temperature,
  preferredModels = GENERAL_GEMINI_MODELS,
  ignoreProviderCooldown = false,
) {
  if (!ignoreProviderCooldown && isProviderCooling('gemini')) return null;

  const baseCandidates = uniqueNonEmpty([
    ...preferredModels,
    env.GEMINI_MODEL,
    ...GENERAL_GEMINI_MODELS,
  ])
    .filter((m) => isModelUsable('gemini', m))
    .slice(0, 4);

  const perAttemptMs = env.GROQ_API_KEY
    ? Math.min(env.LLM_TIMEOUT_MS, 4800)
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
          console.warn(
            `[llm:gemini] model ${model} disabled (${res.status}): ${errText.slice(0, 100)}`,
          );
          continue;
        }
        if (res.status === 429 || res.status >= 500) {
          const retryHeader = Number(res.headers.get('retry-after'));
          const waitSec =
            Number.isFinite(retryHeader) && retryHeader > 0
              ? Math.min(retryHeader, 60)
              : 8;
          modelCooldownUntil.set(`gemini:${model}`, Date.now() + waitSec * 1000);
          console.warn(
            `[llm:gemini] model ${model} HTTP ${res.status}, cooling down ${waitSec}s`,
          );
          continue;
        }
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          console.warn(
            `[llm:gemini] model ${model} HTTP ${res.status}: ${errText.slice(0, 100)}`,
          );
          continue;
        }
        const data = await res.json();
        const parts = data?.candidates?.[0]?.content?.parts || [];
        const text = parts
          .map((p) => p.text || '')
          .join('')
          .trim();
        if (text) return text;
      } catch (err) {
        modelCooldownUntil.set(`gemini:${model}`, Date.now() + 15_000);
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
      .slice(0, 2);
    if (extra.length > 0) {
      const hit = await tryList(extra);
      if (hit) return hit;
    }
  }

  providerCooldownUntil.set('gemini', Date.now() + 4_000);
  return null;
}

async function tryGroqModels(
  systemPrompt,
  userPrompt,
  temperature,
  preferredModels = ASK_GROQ_MODELS,
  ignoreProviderCooldown = false,
) {
  if (!ignoreProviderCooldown && isProviderCooling('groq')) return null;

  const baseCandidates = uniqueNonEmpty([
    ...preferredModels,
    env.GROQ_MODEL,
    ...ASK_GROQ_MODELS,
  ])
    .filter((m) => isModelUsable('groq', m))
    .slice(0, 3);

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
          console.warn(
            `[llm:groq] model ${model} disabled (${res.status}): ${errText.slice(0, 100)}`,
          );
          continue;
        }
        if (res.status === 429 || res.status >= 500) {
          const retryHeader = Number(res.headers.get('retry-after'));
          const waitSec =
            Number.isFinite(retryHeader) && retryHeader > 0
              ? Math.min(retryHeader, 120)
              : 15;
          modelCooldownUntil.set(`groq:${model}`, Date.now() + waitSec * 1000);
          console.warn(
            `[llm:groq] model ${model} HTTP ${res.status}, cooling down ${waitSec}s`,
          );
          continue;
        }
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          console.warn(
            `[llm:groq] model ${model} HTTP ${res.status}: ${errText.slice(0, 100)}`,
          );
          continue;
        }
        const data = await res.json();
        const text = data?.choices?.[0]?.message?.content?.trim();
        if (text) return text;
      } catch (err) {
        modelCooldownUntil.set(`groq:${model}`, Date.now() + 12_000);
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
      .slice(0, 2);
    if (extra.length > 0) {
      const hit = await tryList(extra);
      if (hit) return hit;
    }
  }

  providerCooldownUntil.set('groq', Date.now() + 10_000);
  return null;
}

async function generateTextWithFallback(
  systemPrompt,
  userPrompt,
  temperature = 0.2,
  options = {},
) {
  if (env.LLM_PROVIDER === 'none') return null;

  const defaultOrder =
    env.LLM_PROVIDER === 'gemini' ? ['gemini', 'groq'] : ['groq', 'gemini'];
  const order = options.providerOrder ?? defaultOrder;

  for (const provider of order) {
    const hasKey =
      (provider === 'gemini' && Boolean(env.GEMINI_API_KEY)) ||
      (provider === 'groq' && Boolean(env.GROQ_API_KEY));
    if (!hasKey) continue;

    try {
      const out =
        provider === 'gemini'
          ? await tryGeminiModels(
              systemPrompt,
              userPrompt,
              temperature,
              options.geminiModels ?? GENERAL_GEMINI_MODELS,
              Boolean(options.ignoreProviderCooldown),
            )
          : await tryGroqModels(
              systemPrompt,
              userPrompt,
              temperature,
              options.groqModels ?? ASK_GROQ_MODELS,
              Boolean(options.ignoreProviderCooldown),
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
 * Prefers fast Gemini 3.1 Flash-Lite first to keep Groq quota free for Q&A/moderation.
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

  // Rotate across 3 independent free-tier buckets (~7-8 RPM each) to avoid 15-RPM caps
  const slot = commentaryTurn++ % 3;
  const geminiOrder =
    slot === 1
      ? [
          'gemini-3-flash-preview',
          'gemini-3.1-flash-lite',
          'gemini-3.1-flash-lite-preview',
          'gemini-3.5-flash',
        ]
      : COMMENTARY_GEMINI_MODELS;
  const providerOrder = slot === 2 ? ['groq', 'gemini'] : ['gemini', 'groq'];

  const aiLine = await generateTextWithFallback(
    systemPrompt,
    JSON.stringify(ballFact),
    0.3,
    {
      providerOrder,
      geminiModels: geminiOrder,
      groqModels: COMMENTARY_GROQ_MODELS,
    },
  );
  if (!aiLine) return fallbackBallCommentary(ball);
  return aiLine.replace(/\s+/g, ' ').trim();
}

const ABUSIVE_PATTERN =
  /\b(fuck|fucking|shit|bitch|asshole|bastard|dick|cunt|slut|whore|idiot|moron|stupid|dumbass|retard|kill yourself|kys|hate you|chutiya|madarchod|behenchod|bhosdike|harami|kamina|gandu|randi)\b/i;

const THREAT_PATTERN =
  /\b(kill|murder|stab|shoot|bomb|blow up|attack|beat|smash|break|hurt|harm|hunt|slaughter|hang|burn|destroy|assault|choke|slit|rape|suicide)\s+(?:the\s+|that\s+|this\s+|an?\s+|some\s+|all\s+|our\s+|your\s+)?(?:[a-z']+\s+){0,2}(you|him|her|them|your|ur|u|everyone|all|people|fans|players|umpire|umpires|referee|family|legs|face|head|house)\b|\b(i(?:'m| will| gonna|'ll| am going to)|we(?:'ll| will)|someone should)\s+(?:[a-z']+\s+){0,2}(find|get|hurt|kill|beat|attack|shoot|stab|destroy|break|end|ruin)\b|\b(watch your back|watch yourself|wait outside|meet me outside|going to regret|you(?:'ll| will) regret|coming for you|make you pay|you(?:'re| are) dead|hope you die|go die|drop dead|not be allowed to live|should not live|shouldn't live|deserve to die|find where you live|track you down|catch you after|leaves? .+ safely)\b/i;

const HATE_PATTERN =
  /\b(go back to your country|go back where you came from|dirty people|people like you should|your kind does not belong|subhuman|vermin)\b/i;

/**
 * M5: Moderates fan chat using deterministic slur/threat/hate checks followed
 * by an LLM safety classification (preferring Groq safeguard-20b, then Gemini 3.1).
 */
export async function moderateChatMessage(text) {
  if (
    ABUSIVE_PATTERN.test(text) ||
    THREAT_PATTERN.test(text) ||
    HATE_PATTERN.test(text)
  ) {
    return {
      allowed: false,
      reason: 'Message contains abusive, hateful, or threatening language.',
    };
  }

  const hasAnyKey = Boolean(env.GEMINI_API_KEY || env.GROQ_API_KEY);
  if (!hasAnyKey || env.LLM_PROVIDER === 'none') {
    return { allowed: true };
  }

  const systemPrompt = [
    'You are a strict safety moderator for a public live sports chat.',
    'Reply ONLY ALLOW or BLOCK.',
    'Reply BLOCK for ANY abuse, hate speech, xenophobia (e.g. "go back to your country", "dirty people"), dehumanization or death wishes ("should not be allowed to live"), direct or implied threats, intimidation, stalking, or incitement to harm players, fans, or officials (e.g. "break that umpire\'s legs").',
    'Reply ALLOW only for harmless cricket banter like "what a six", "come on India", or "bowler got smashed".',
  ].join(' ');

  const verdict = await generateTextWithFallback(
    systemPrompt,
    `Message: ${JSON.stringify(text)}`,
    0,
    {
      providerOrder: ['groq', 'gemini'],
      groqModels: MODERATION_GROQ_MODELS,
      geminiModels: COMMENTARY_GEMINI_MODELS,
    },
  );

  if (verdict && /\bBLOCK\b/i.test(verdict)) {
    return {
      allowed: false,
      reason: 'Message flagged by AI moderation for abuse, hate, or threats.',
    };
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
  const oversBreakdown = [];
  const allFallOfWickets = [];
  const matchTotals = {
    totalRuns: 0,
    totalWickets: 0,
    totalSixes: 0,
    totalFours: 0,
    totalExtras: 0,
    totalWides: 0,
    totalNoBalls: 0,
    totalByes: 0,
    totalLegByes: 0,
  };

  for (const inn of [1, 2]) {
    const innBalls = balls.filter((b) => b.innings === inn);
    if (innBalls.length === 0) continue;

    const battersMap = new Map();
    const bowlersMap = new Map();
    const oversMap = new Map();
    const fallOfWickets = [];
    let innSixes = 0;
    let innFours = 0;
    let innExtras = 0;
    let innWides = 0;
    let innNoBalls = 0;
    let innByes = 0;
    let innLegByes = 0;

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
      if (b.extras > 0) {
        innExtras += b.extras;
        matchTotals.totalExtras += b.extras;
        if (b.extra_type === 'wide') {
          innWides += b.extras;
          matchTotals.totalWides += b.extras;
        } else if (b.extra_type === 'noball') {
          innNoBalls += b.extras;
          matchTotals.totalNoBalls += b.extras;
        } else if (b.extra_type === 'bye') {
          innByes += b.extras;
          matchTotals.totalByes += b.extras;
        } else if (b.extra_type === 'legbye') {
          innLegByes += b.extras;
          matchTotals.totalLegByes += b.extras;
        }
      }
      if (b.is_wicket) {
        bat.out = true;
        bat.dismissal = `${b.wicket_type || 'out'} (b ${b.bowler})`;
        const fow = {
          innings: inn,
          battingTeam: b.batting_team,
          score: `${b.total_runs}/${b.total_wickets}`,
          over: formatOvers(b.legal_balls),
          batsman: b.dismissed_player || b.batsman,
          bowler: b.bowler,
          wicketType: b.wicket_type || 'out',
        };
        fallOfWickets.push(fow);
        allFallOfWickets.push(fow);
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

      if (!oversMap.has(b.over_number)) {
        oversMap.set(b.over_number, {
          innings: inn,
          battingTeam: b.batting_team,
          over: b.over_number,
          runs: 0,
          wickets: 0,
          bowler: b.bowler,
        });
      }
      const ov = oversMap.get(b.over_number);
      ov.runs += b.runs_batter + b.extras;
      if (b.is_wicket) ov.wickets += 1;
      ov.bowler = b.bowler;
    }

    for (const ov of oversMap.values()) {
      oversBreakdown.push(ov);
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
    const candidateBowler =
      [...bowling].sort(
        (a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded,
      )[0] ?? null;
    const topWicketTaker =
      candidateBowler && candidateBowler.wickets > 0 ? candidateBowler : null;

    inningsStats[`innings${inn}`] = {
      battingTeam: lastBall.batting_team,
      bowlingTeam: lastBall.bowling_team,
      totalRuns: lastBall.total_runs,
      totalWickets: lastBall.total_wickets,
      overs: formatOvers(lastBall.legal_balls),
      runRate: calculateRunRate(lastBall.total_runs, lastBall.legal_balls),
      fours: innFours,
      sixes: innSixes,
      extras: {
        total: innExtras,
        wides: innWides,
        noBalls: innNoBalls,
        byes: innByes,
        legByes: innLegByes,
      },
      topScorer,
      topWicketTaker,
      batting,
      bowling,
      fallOfWickets,
    };
  }

  const latestBall = balls[balls.length - 1] ?? null;
  const inn2 = inningsStats.innings2 ?? null;
  const latestLegalBalls = latestBall?.legal_balls ?? 0;
  const maxBalls = match.overs_limit * 6;
  const ballsRemaining = Math.max(0, maxBalls - latestLegalBalls);
  const runsNeeded =
    match.innings === 2 && match.target != null && inn2
      ? Math.max(0, match.target - inn2.totalRuns)
      : match.innings === 2 && match.target != null
        ? match.target
        : null;

  const mostExpensiveOver =
    [...oversBreakdown].sort(
      (a, b) => b.runs - a.runs || a.over - b.over,
    )[0] ?? null;
  const lastWicket = allFallOfWickets[allFallOfWickets.length - 1] ?? null;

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
    liveState: latestBall
      ? {
          battingTeam: latestBall.batting_team,
          bowlingTeam: latestBall.bowling_team,
          currentStriker: latestBall.batsman,
          currentNonStriker: latestBall.non_striker,
          currentBowler: latestBall.bowler,
          latestOver: `${latestBall.over_number - 1}.${latestBall.ball_in_over}`,
          latestScore: `${latestBall.total_runs}/${latestBall.total_wickets}`,
          runsNeeded,
          ballsRemaining: match.innings === 2 ? ballsRemaining : null,
        }
      : null,
    matchTotals,
    mostExpensiveOver,
    lastWicket,
    oversBreakdown,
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

  // Strictly refuse questions about other matches, past days, or out-of-scope data
  if (
    /\b(yesterday|yesterday's|last match|previous match|earlier match|other match|tomorrow|next match|last week|last year|2020|2021|2022|2023|2024|2025|weather|rain|stadium|pitch|umpire|toss|career|ipl|world cup|test match|odi|predict|who will win|odds|salary|age|coach|captain|wife|born|debut)\b/.test(
      q,
    )
  ) {
    return 'I cannot answer that because the stored match data only tracks live ball-by-ball deliveries, scores, batting, and bowling figures for this current live match.';
  }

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

  // Extras breakdown
  if (/\b(extra|extras|wide|wides|no ball|noball|no-ball|bye|byes|legbye|leg bye)\b/.test(q)) {
    const t = stats.matchTotals || {};
    return `Total extras in this match cycle: ${t.totalExtras ?? 0} (${t.totalWides ?? 0} wide(s), ${t.totalNoBalls ?? 0} no-ball(s), ${t.totalByes ?? 0} bye(s), ${t.totalLegByes ?? 0} leg-bye(s)).`;
  }

  // Last wicket / how wicket fell
  if (/\b(last wicket|wicket fall|how did .+ get out|how .+ out|dismissal)\b/.test(q)) {
    if (!stats.lastWicket) {
      return 'No wickets have fallen yet in the current match cycle.';
    }
    const lw = stats.lastWicket;
    return `The last wicket was ${lw.batsman} (${lw.wicketType}) bowled by ${lw.bowler} at ${lw.battingTeam} ${lw.score} in ${lw.over} overs (innings ${lw.innings}).`;
  }

  // Most expensive over (handles any phrasing: "most expensive over", "which over was the most expensive?")
  if (
    (/\b(expensive|costliest|highest scoring|biggest)\b/.test(q) &&
      /\bover\b/.test(q)) ||
    /\bmost runs in an over\b/.test(q)
  ) {
    if (!stats.mostExpensiveOver) {
      return 'No overs have been bowled yet in the current match cycle.';
    }
    const mo = stats.mostExpensiveOver;
    return `The most expensive over so far is innings ${mo.innings}, over ${mo.over} (${mo.bowler} to ${mo.battingTeam}), which cost ${mo.runs} runs${mo.wickets > 0 ? ` and ${mo.wickets} wicket(s)` : ''}.`;
  }

  // Who is bowling right now (English + Hindi/Hinglish)
  if (/\b(who is bowling|who's bowling|current bowler|bowling now|kaun ball|kaun bowling|gendbaaz)\b/.test(q)) {
    if (!stats.liveState?.currentBowler) {
      return 'No bowler has bowled yet in the current match cycle.';
    }
    const bowler = allBowlers.find(
      (b) => b.name === stats.liveState.currentBowler,
    );
    return bowler
      ? `${bowler.name} (${bowler.team}) is currently bowling (${bowler.wickets} wicket(s) for ${bowler.runsConceded} runs in ${bowler.overs} overs, economy ${bowler.economy}).`
      : `${stats.liveState.currentBowler} is currently bowling.`;
  }

  // Who is batting / at the crease
  if (/\b(who is batting|who's batting|at the crease|on strike|current batter|ballebaaz)\b/.test(q)) {
    if (!stats.liveState?.currentStriker) {
      return 'No batters have faced a delivery yet in the current match cycle.';
    }
    return `At the crease for ${stats.liveState.battingTeam}: ${stats.liveState.currentStriker} (on strike) and ${stats.liveState.currentNonStriker}.`;
  }

  // Runs needed to win / chase status
  if (/\b(need|needed|to win|chase|chasing|balls left|balls remaining|runs left|kitne chahiye|jeetna)\b/.test(q)) {
    if (stats.currentInnings === 1 || stats.target == null) {
      const inn1 = stats.innings1;
      return `Innings 1 is still underway (${inn1?.battingTeam}: ${inn1?.totalRuns}/${inn1?.totalWickets} in ${inn1?.overs} overs); no chase target has been set yet.`;
    }
    const ls = stats.liveState;
    return `${ls.battingTeam} need ${ls.runsNeeded} run(s) from ${ls.ballsRemaining} legal ball(s) to reach the target of ${stats.target} (current score ${ls.latestScore}).`;
  }

  const totalSixes =
    stats.matchTotals?.totalSixes ??
    allBatters.reduce((sum, b) => sum + (b.sixes || 0), 0);
  const totalFours =
    stats.matchTotals?.totalFours ??
    allBatters.reduce((sum, b) => sum + (b.fours || 0), 0);

  if (
    (/\b(six|sixes|6s|chhakke|chhakka)\b/.test(q) &&
      /\b(four|fours|4s|boundar|chauke|chauka)\b/.test(q))
  ) {
    return `In the current match cycle, ${totalSixes} six(es) and ${totalFours} four(s) have been hit.`;
  }
  if (/\b(six|sixes|6s|chhakke|chhakka)\b/.test(q)) {
    return `${totalSixes} six(es) have been hit in the current match cycle (${
      stats.innings1 ? `${stats.innings1.battingTeam}: ${stats.innings1.sixes ?? 0}` : ''
    }${
      stats.innings1 && stats.innings2 ? ', ' : ''
    }${
      stats.innings2 ? `${stats.innings2.battingTeam}: ${stats.innings2.sixes ?? 0}` : ''
    }).`;
  }
  if (/\b(four|fours|4s|boundar|chauke|chauka)\b/.test(q)) {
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
    if (!top || top.wickets === 0) {
      return 'No wickets have fallen yet in the current match cycle (0 wickets taken so far).';
    }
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

  // Hindi/Hinglish wickets
  if (/\b(kitne wicket|wicket gire|kitna wicket)\b/.test(q)) {
    return `Total wickets fallen in this match cycle: ${stats.matchTotals?.totalWickets ?? 0}.`;
  }

  // Current score & run rate (including Hindi/Hinglish "kitne run bane hain")
  if (
    (/\b(current score|score|run rate|overs|target|status|kitne run|kitna score|run bane)\b/.test(q) &&
      !/\bdid\b/.test(q))
  ) {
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
 */
export async function answerMatchQuestion(matchId, question) {
  const stats = await buildGroundedMatchStats(matchId);
  if (!stats) {
    return 'Match not found.';
  }
  if (stats.totalDeliveriesRecorded === 0) {
    return "I don't have any ball-by-ball data for this match cycle yet, so I cannot answer match stats questions right now.";
  }

  // Guard yesterday / external / 0-wicket edge cases cleanly even before LLM
  const qLower = question.toLowerCase();
  if (
    /\b(yesterday|yesterday's|last match|previous match|earlier match|other match|tomorrow|next match)\b/.test(
      qLower,
    )
  ) {
    return 'I cannot answer that because the stored match data only tracks this current live demo match, not yesterday’s or other matches.';
  }

  const systemPrompt = [
    'You are Krikbuzz AI, a strictly grounded cricket match analyst.',
    'RULES:',
    '1. Answer ONLY using the exact facts and numbers in the recorded match JSON below.',
    '2. NEVER invent, estimate, or extrapolate any number, player, weather, toss, career stat, or future outcome.',
    '3. If the question asks about ANY player not present in the recorded match JSON (for example Sachin Tendulkar, MS Dhoni), or about yesterday\'s/other matches, weather, pitch, toss, umpires, career stats, or future outcomes, clearly refuse: "I cannot answer that from the stored match data." NEVER substitute today\'s team score for another player or match.',
    '4. If asked who has the most wickets when every bowler has 0 wickets, clearly state that no wickets have fallen yet.',
    '5. If the user asks in Hindi or Hinglish (e.g. "kitne run bane hain?"), understand the cricket question and answer clearly using ONLY the recorded figures (liveState, matchTotals, extras, oversBreakdown, lastWicket, batting, bowling).',
    '6. Keep answers concise (1 to 3 sentences) in plain natural language.',
  ].join('\n');

  const userPrompt = `RECORDED_MATCH_STATS:\n${JSON.stringify(stats)}\n\nQUESTION: ${question}`;
  const aiAnswer = await generateTextWithFallback(systemPrompt, userPrompt, 0, {
    providerOrder: ['groq', 'gemini'],
    groqModels: ASK_GROQ_MODELS,
    geminiModels: GENERAL_GEMINI_MODELS,
    ignoreProviderCooldown: true,
  });

  if (!aiAnswer) {
    return deterministicAnswer(question, stats);
  }
  return aiAnswer;
}

/**
 * G2: Generates 3 factual highlights when an innings finishes.
 * Prefers fast Gemini 3.1 Flash-Lite first, then Groq failover.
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
    {
      providerOrder: ['gemini', 'groq'],
      geminiModels: COMMENTARY_GEMINI_MODELS,
      groqModels: ASK_GROQ_MODELS,
      ignoreProviderCooldown: true,
    },
  );
  if (!raw) return fallbackHighlights;

  const lines = raw
    .split('\n')
    .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter(Boolean)
    .slice(0, 3);

  return lines.length === 3 ? lines : fallbackHighlights;
}
