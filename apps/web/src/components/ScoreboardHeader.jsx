import { Bell, BellOff, LogIn, LogOut, Mic, MicOff, Play } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { useSpeechRecognition } from '../hooks/useSpeechRecognition';

const STATUS_TEXT = {
  live: 'Live',
  connecting: 'Connecting',
  reconnecting: 'Reconnecting',
  offline: 'Offline',
};

export function ballToken(ball, isLatest = false) {
  let label = String(ball.runsBatter);
  const classes = ['cell'];

  if (ball.isWicket) {
    label = 'W';
    classes.push('cell--wicket');
  } else if (ball.extraType === 'wide') {
    label = `${ball.runsBatter + ball.extras}Wd`;
    classes.push('cell--extra');
  } else if (ball.extraType === 'noball') {
    label = `${ball.runsBatter + ball.extras}Nb`;
    classes.push('cell--extra');
  } else if (ball.extraType === 'bye' || ball.extraType === 'legbye') {
    label = `${ball.extras}${ball.extraType === 'bye' ? 'B' : 'Lb'}`;
    classes.push('cell--extra');
  } else if (ball.runsBatter === 6) {
    classes.push('cell--six');
  } else if (ball.runsBatter === 4) {
    classes.push('cell--four');
  }

  if (isLatest) {
    classes.push('cell--new');
  }

  return { label, className: classes.join(' ') };
}

export function computeCreaseTables(balls, match) {
  if (!balls || balls.length === 0 || !match) return null;
  const activeBalls = balls.filter(
    (b) => b.cycle === match.cycle && b.innings === match.innings,
  );
  if (activeBalls.length === 0) return null;

  const latest = activeBalls[activeBalls.length - 1];
  const battersMap = new Map();
  const bowlersMap = new Map();

  for (const b of activeBalls) {
    if (!battersMap.has(b.batsman)) {
      battersMap.set(b.batsman, {
        name: b.batsman,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false,
      });
    }
    const bat = battersMap.get(b.batsman);
    bat.runs += b.runsBatter;
    if (b.extraType !== 'wide') bat.balls += 1;
    if (b.runsBatter === 4) bat.fours += 1;
    if (b.runsBatter === 6) bat.sixes += 1;
    if (b.isWicket) bat.out = true;

    if (!bowlersMap.has(b.bowler)) {
      bowlersMap.set(b.bowler, {
        name: b.bowler,
        legalBalls: 0,
        runs: 0,
        wickets: 0,
      });
    }
    const bowl = bowlersMap.get(b.bowler);
    if (b.isLegal) bowl.legalBalls += 1;
    if (b.extraType !== 'bye' && b.extraType !== 'legbye') {
      bowl.runs += b.runsBatter + b.extras;
    }
    if (b.isWicket && b.wicketType !== 'run out') bowl.wickets += 1;
  }

  const batters = [...battersMap.values()];
  const activeBatters = batters.filter(
    (b) =>
      b.name === latest.batsman ||
      b.name === latest.nonStriker ||
      b.runs > 0 ||
      b.out,
  );

  return {
    strikerName: latest.batsman,
    nonStrikerName: latest.nonStriker,
    currentBowlerName: latest.bowler,
    batters: activeBatters.slice(-5),
    bowlers: [...bowlersMap.values()].slice(-4),
  };
}

function buildLedger(balls, match) {
  const oversLimit = match?.oversLimit ?? 5;
  const activeBalls = (balls || []).filter(
    (b) => b.cycle === match?.cycle && b.innings === match?.innings,
  );
  const lastSeq = activeBalls[activeBalls.length - 1]?.seq ?? 0;

  const byOver = new Map();
  for (const b of activeBalls) {
    if (!byOver.has(b.over)) {
      byOver.set(b.over, []);
    }
    byOver.get(b.over).push(b);
  }

  const activeOver =
    activeBalls.length > 0 ? activeBalls[activeBalls.length - 1].over : 1;

  return {
    lastSeq,
    rows: Array.from({ length: oversLimit }, (_, idx) => {
      const over = idx + 1;
      const deliveries = byOver.get(over) ?? [];
      const legalCount = deliveries.filter((d) => d.isLegal).length;
      const empty = Math.max(0, 6 - legalCount);
      const runs = deliveries.reduce(
        (sum, d) => sum + d.runsBatter + d.extras,
        0,
      );

      return {
        over,
        balls: deliveries,
        empty,
        runs,
        started: deliveries.length > 0,
        current: over === activeOver && match?.status === 'live',
      };
    }),
  };
}

export function ScoreboardHeader({
  match,
  balls,
  streamStatus,
  user,
  onOpenAuth,
  onLogout,
  wicketAlertsEnabled,
  onToggleWicketAlerts,
  onSimulateBall,
  simulating,
  onAskFromBar,
}) {
  const [askInput, setAskInput] = useState('');
  const askBarId = useId();

  const voice = useSpeechRecognition((transcript) => {
    setAskInput(transcript);
    onAskFromBar(transcript);
  });

  const ledger = useMemo(() => buildLedger(balls, match), [balls, match]);

  const sb = match?.scoreboard;
  const battingTeam = sb?.battingTeam ?? match?.teamA ?? 'IND';
  const bowlingTeam = sb?.bowlingTeam ?? match?.teamB ?? 'AUS';
  const oversLimit = match?.oversLimit ?? 5;

  const runsNeeded =
    match?.innings === 2 && sb?.target != null
      ? Math.max(0, sb.target - sb.runs)
      : null;
  const ballsLeft = Math.max(0, oversLimit * 6 - (sb?.legalBalls ?? 0));

  const handleBarAskSubmit = (e) => {
    e.preventDefault();
    const trimmed = askInput.trim();
    if (!trimmed) return;
    onAskFromBar(trimmed);
    setAskInput('');
  };

  return (
    <header>
      <div className="bar">
        <div className="wrap bar__in">
          <div className="bar__brand">
            <span className="bar__mark">Krikbuzz</span>
            <span className="bar__match">
              {match?.title || 'Live Match Centre'}
            </span>
          </div>

          <form
            className="bar__find"
            role="search"
            onSubmit={handleBarAskSubmit}
          >
            <label htmlFor={askBarId} className="sr-only">
              Ask the match a question
            </label>
            <input
              id={askBarId}
              type="search"
              value={askInput}
              onChange={(e) => setAskInput(e.target.value)}
              placeholder="Ask the match: top scorer, wickets, run rate"
              autoComplete="off"
            />
            {voice.supported && (
              <button
                type="button"
                onClick={voice.listen}
                aria-label={
                  voice.listening ? 'Listening' : 'Voice ask the match'
                }
                className={`btn btn--s ${voice.listening ? 'btn--ghost-on' : 'btn--secondary'}`}
              >
                {voice.listening ? (
                  <MicOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Mic className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            )}
          </form>

          <div className="bar__acts">
            <button
              type="button"
              onClick={onToggleWicketAlerts}
              aria-pressed={wicketAlertsEnabled}
              aria-label={
                wicketAlertsEnabled
                  ? 'Disable wicket alerts'
                  : 'Enable wicket alerts'
              }
              className={`btn btn--s ${wicketAlertsEnabled ? 'btn--ghost-on' : 'btn--ghost'}`}
            >
              {wicketAlertsEnabled ? (
                <Bell className="h-4 w-4" aria-hidden="true" />
              ) : (
                <BellOff className="h-4 w-4" aria-hidden="true" />
              )}
              <span className="hidden md:inline">Alerts</span>
            </button>

            {user?.role === 'admin' && (
              <button
                type="button"
                disabled={simulating}
                onClick={onSimulateBall}
                className="btn btn--s btn--secondary"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                {simulating ? 'Bowling' : 'Bowl 1'}
              </button>
            )}

            {user ? (
              <button
                type="button"
                onClick={onLogout}
                className="btn btn--s btn--ghost"
              >
                <span className="max-w-[90px] truncate">{user.name}</span>
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenAuth}
                className="btn btn--s btn--primary"
              >
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                Sign in
              </button>
            )}
          </div>
        </div>
      </div>

      {match && sb && (
        <div aria-live="polite" className="band">
          <div className="wrap band__in">
            <div>
              <p className="band__state">
                <span
                  role="status"
                  className="band__live"
                  data-status={streamStatus}
                >
                  <i aria-hidden="true" />
                  {STATUS_TEXT[streamStatus] ?? 'Connecting'}
                </span>
                <span>Innings {match.innings} of 2</span>
                <span>Cycle {match.cycle}</span>
                {match.status === 'innings_break' && <span>Innings break</span>}
                {match.status === 'completed' && <span>Match complete</span>}
              </p>

              <h1 className="band__teams">
                {battingTeam} vs {bowlingTeam}
              </h1>

              <p className="band__score">
                <span className="band__side">{battingTeam}</span>
                <span className="band__runs">
                  {sb.runs}/{sb.wickets}
                </span>
                <span className="band__overs">
                  {sb.overs} of {oversLimit} overs
                </span>
              </p>

              {runsNeeded !== null &&
                runsNeeded > 0 &&
                ballsLeft > 0 &&
                match.status !== 'completed' && (
                  <p className="band__need">
                    {battingTeam} need {runsNeeded} from {ballsLeft}{' '}
                    {ballsLeft === 1 ? 'ball' : 'balls'}
                  </p>
                )}

              <dl className="facts">
                <div>
                  <dt>Run rate</dt>
                  <dd>{Number(sb.runRate).toFixed(2)}</dd>
                </div>
                {match.innings === 2 &&
                  sb.requiredRunRate != null &&
                  runsNeeded > 0 && (
                    <div>
                      <dt>Required rate</dt>
                      <dd>{Number(sb.requiredRunRate).toFixed(2)}</dd>
                    </div>
                  )}
                {sb.target != null && (
                  <div>
                    <dt>Target</dt>
                    <dd>{sb.target}</dd>
                  </div>
                )}
              </dl>
            </div>

            <div
              className="ledger"
              role="group"
              aria-label="This innings, over by over"
            >
              {ledger.rows.map((row) => (
                <div
                  key={row.over}
                  className="ledger__row"
                  data-current={row.current ? '' : undefined}
                >
                  <span className="ledger__no">Over {row.over}</span>
                  <span className="ledger__cells">
                    {row.balls.map((b) => {
                      const tok = ballToken(b, b.seq === ledger.lastSeq);
                      return (
                        <span key={b.seq} className={tok.className}>
                          {tok.label}
                        </span>
                      );
                    })}
                    {Array.from({ length: row.empty }, (_, i) => (
                      <span
                        key={`e${i}`}
                        className="cell cell--empty"
                        aria-hidden="true"
                      />
                    ))}
                  </span>
                  <span className="ledger__sum">
                    {row.started ? row.runs : ''}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
