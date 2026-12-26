import { useCallback, useEffect, useRef, useState } from 'react';
import { AskTab } from './components/AskTab';
import { AuthDialog } from './components/AuthDialog';
import { ChatTab } from './components/ChatTab';
import { LiveFeedTab } from './components/LiveFeedTab';
import { PredictionsTab } from './components/PredictionsTab';
import { ScoreboardHeader } from './components/ScoreboardHeader';
import { useMatchStream } from './hooks/useMatchStream';
import {
  api,
  clearStoredAuth,
  getStoredAuth,
  loadMatchCache,
  saveMatchCache,
  saveStoredAuth,
} from './lib/api';

const MOBILE_TABS = [
  { id: 'live', label: 'Commentary' },
  { id: 'predict', label: 'Predict' },
  { id: 'chat', label: 'Chat' },
  { id: 'ask', label: 'Ask match' },
];

function formatPillLabel(ball) {
  if (ball.isWicket) return 'W';
  if (ball.extraType === 'wide') return `${ball.runsBatter + ball.extras}Wd`;
  if (ball.extraType === 'noball') return `${ball.runsBatter + ball.extras}Nb`;
  if (ball.extraType === 'bye' || ball.extraType === 'legbye') {
    return `${ball.extras}${ball.extraType === 'bye' ? 'B' : 'Lb'}`;
  }
  return String(ball.runsBatter);
}

export default function App() {
  const matchId = 'demo';
  const [mobileTab, setMobileTab] = useState('live');
  const [authOpen, setAuthOpen] = useState(false);
  const [user, setUser] = useState(() => getStoredAuth().user);

  const [match, setMatch] = useState(() => loadMatchCache(matchId)?.match ?? null);
  const [balls, setBalls] = useState(() => loadMatchCache(matchId)?.balls ?? []);
  const [leaderboard, setLeaderboard] = useState([]);
  const [myPredictions, setMyPredictions] = useState([]);
  const [chatMessages, setChatMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [initialLoaded, setInitialLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [simulating, setSimulating] = useState(false);
  const [wicketAlertsEnabled, setWicketAlertsEnabled] = useState(false);
  const [askHistory, setAskHistory] = useState([]);
  const [askLoading, setAskLoading] = useState(false);
  const [askError, setAskError] = useState('');
  const wicketAlertsRef = useRef(false);
  const matchCycleRef = useRef(match?.cycle ?? 0);
  const tabRefs = useRef([]);

  useEffect(() => {
    wicketAlertsRef.current = wicketAlertsEnabled;
  }, [wicketAlertsEnabled]);

  useEffect(() => {
    if (match?.cycle) {
      matchCycleRef.current = match.cycle;
    }
  }, [match?.cycle]);

  const initialSeq =
    balls.length > 0 ? balls[balls.length - 1].seq : (match?.lastSeq ?? 0);

  const refreshAuthedData = useCallback(async () => {
    if (!getStoredAuth().token) {
      setMyPredictions([]);
      return;
    }
    try {
      const res = await api.getMyPredictions(matchId);
      setMyPredictions(res.predictions);
    } catch {
      // Ignore if token expired
    }
  }, [matchId]);

  useEffect(() => {
    let active = true;
    const loadInitial = async () => {
      setLoading(true);
      setLoadError('');
      try {
        const [matchRes, ballsRes, lbRes, chatRes] = await Promise.all([
          api.getMatch(matchId),
          api.getBalls(matchId),
          api.getLeaderboard(matchId),
          api.getChat(matchId),
        ]);
        if (!active) return;
        const latestFetchedBall =
          ballsRes.balls.length > 0
            ? ballsRes.balls[ballsRes.balls.length - 1]
            : null;
        let syncedMatch = matchRes.match;
        if (
          latestFetchedBall &&
          latestFetchedBall.seq > (syncedMatch.lastSeq ?? 0) &&
          latestFetchedBall.cycle === syncedMatch.cycle
        ) {
          const maxBalls = (syncedMatch.oversLimit ?? 5) * 6;
          const remaining = Math.max(0, maxBalls - latestFetchedBall.legalBalls);
          const needed =
            latestFetchedBall.innings === 2 && syncedMatch.target != null
              ? Math.max(0, syncedMatch.target - latestFetchedBall.totalRuns)
              : null;
          syncedMatch = {
            ...syncedMatch,
            innings: latestFetchedBall.innings,
            lastSeq: latestFetchedBall.seq,
            scoreboard: {
              ...syncedMatch.scoreboard,
              battingTeam: latestFetchedBall.battingTeam,
              bowlingTeam: latestFetchedBall.bowlingTeam,
              runs: latestFetchedBall.totalRuns,
              wickets: latestFetchedBall.totalWickets,
              legalBalls: latestFetchedBall.legalBalls,
              overs: latestFetchedBall.overs,
              runRate: latestFetchedBall.runRate,
              requiredRunRate:
                needed !== null && needed > 0 && remaining > 0
                  ? Number(((needed * 6) / remaining).toFixed(2))
                  : null,
            },
          };
        }

        setMatch(syncedMatch);
        setBalls(ballsRes.balls);
        setLeaderboard(lbRes.leaderboard);
        setChatMessages(chatRes.messages);
        saveMatchCache(matchId, {
          match: syncedMatch,
          balls: ballsRes.balls,
        });
        await refreshAuthedData();
      } catch (err) {
        if (!active) return;
        const cached = loadMatchCache(matchId);
        if (cached) {
          setMatch(cached.match);
          setBalls(cached.balls);
          setLoadError('Offline mode: displaying last cached scorecard.');
        } else {
          setLoadError(err.message || 'Failed to load live match.');
        }
      } finally {
        if (active) {
          setLoading(false);
          setInitialLoaded(true);
        }
      }
    };
    void loadInitial();
    return () => {
      active = false;
    };
  }, [matchId, refreshAuthedData]);

  const notifyWicket = useCallback((ball) => {
    if (!wicketAlertsRef.current) return;
    if (
      typeof Notification === 'undefined' ||
      Notification.permission !== 'granted'
    ) {
      return;
    }
    new Notification(`Wicket: ${ball.batsman} out`, {
      body: `${ball.battingTeam} ${ball.totalRuns}/${ball.totalWickets} (${ball.overs} ov), b ${ball.bowler}`,
      icon: '/icon.svg',
    });
  }, []);

  const handleBall = useCallback(
    (ball) => {
      if (matchCycleRef.current && ball.cycle < matchCycleRef.current) {
        return;
      }

      setBalls((prev) => {
        if (prev.some((b) => b.seq === ball.seq)) return prev;
        const isNewCycle =
          prev.length > 0 && ball.cycle !== prev[prev.length - 1].cycle;
        return isNewCycle ? [ball] : [...prev.slice(-119), ball];
      });

      setMatch((prev) => {
        if (!prev) return prev;
        const prevPills =
          prev.cycle !== ball.cycle || prev.innings !== ball.innings
            ? []
            : prev.scoreboard.recentBalls;
        const nextRecent = [
          ...prevPills.filter((p) => p.seq !== ball.seq),
          {
            seq: ball.seq,
            label: formatPillLabel(ball),
            isWicket: ball.isWicket,
            runs: ball.runsBatter + ball.extras,
          },
        ].slice(-6);

        const maxBalls = (prev.oversLimit ?? 5) * 6;
        const remainingBalls = Math.max(0, maxBalls - ball.legalBalls);
        const runsNeeded =
          ball.innings === 2 && prev.target != null
            ? Math.max(0, prev.target - ball.totalRuns)
            : null;
        const nextReqRate =
          ball.innings === 2 &&
          runsNeeded !== null &&
          runsNeeded > 0 &&
          remainingBalls > 0
            ? Number(((runsNeeded * 6) / remainingBalls).toFixed(2))
            : null;

        return {
          ...prev,
          status: 'live',
          cycle: ball.cycle,
          innings: ball.innings,
          lastSeq: ball.seq,
          innings1Summary:
            prev.cycle !== ball.cycle ? null : prev.innings1Summary,
          innings2Summary:
            prev.cycle !== ball.cycle ? null : prev.innings2Summary,
          scoreboard: {
            ...prev.scoreboard,
            battingTeam: ball.battingTeam,
            bowlingTeam: ball.bowlingTeam,
            runs: ball.totalRuns,
            wickets: ball.totalWickets,
            legalBalls: ball.legalBalls,
            overs: ball.overs,
            runRate: ball.runRate,
            target: prev.target,
            requiredRunRate: nextReqRate,
            recentBalls: nextRecent,
          },
        };
      });

      if (ball.isWicket) {
        notifyWicket(ball);
      }

      if (ball.isLegal && ball.legalBalls % 6 === 0) {
        void refreshAuthedData();
      }
    },
    [notifyWicket, refreshAuthedData],
  );

  useEffect(() => {
    if (match) {
      saveMatchCache(matchId, { match, balls: balls.slice(-30) });
    }
  }, [match, balls, matchId]);

  const handleCommentary = useCallback((evt) => {
    setBalls((prev) =>
      prev.map((b) =>
        b.seq === evt.seq ? { ...b, commentary: evt.commentary } : b,
      ),
    );
  }, []);

  const handleChat = useCallback((message) => {
    setChatMessages((prev) => {
      if (prev.some((m) => m.id === message.id)) return prev;
      return [...prev.slice(-49), message];
    });
  }, []);

  const handleLeaderboard = useCallback(
    (lb) => {
      setLeaderboard(lb);
      void refreshAuthedData();
    },
    [refreshAuthedData],
  );

  const handleSummary = useCallback((evt) => {
    setMatch((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        innings1Summary:
          evt.innings === 1 ? evt.highlights : prev.innings1Summary,
        innings2Summary:
          evt.innings === 2 ? evt.highlights : prev.innings2Summary,
      };
    });
  }, []);

  const handleMatchState = useCallback(
    (evt) => {
      setMatch((prev) =>
        prev
          ? {
              ...prev,
              status: evt.status,
              innings: evt.innings,
              cycle: evt.cycle,
              target: evt.target,
              scoreboard: {
                ...prev.scoreboard,
                target: evt.target,
              },
            }
          : prev,
      );
      if (evt.status === 'live' && evt.innings === 1) {
        void refreshAuthedData();
      }
    },
    [refreshAuthedData],
  );

  const { streamStatus } = useMatchStream({
    matchId,
    initialSeq,
    enabled: initialLoaded,
    onBall: handleBall,
    onCommentary: handleCommentary,
    onChat: handleChat,
    onLeaderboard: handleLeaderboard,
    onSummary: handleSummary,
    onMatchState: handleMatchState,
  });

  const handleToggleWicketAlerts = async () => {
    if (wicketAlertsEnabled) {
      setWicketAlertsEnabled(false);
      return;
    }
    if (typeof Notification === 'undefined') return;
    const perm =
      Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();
    if (perm === 'granted') {
      setWicketAlertsEnabled(true);
    }
  };

  const handleAuthSuccess = (token, nextUser) => {
    saveStoredAuth(token, nextUser);
    setUser(nextUser);
    void refreshAuthedData();
  };

  const handleLogout = () => {
    clearStoredAuth();
    setUser(null);
    setMyPredictions([]);
  };

  const handlePlacePrediction = async (payload) => {
    const res = await api.placePrediction(matchId, payload);
    setMyPredictions((prev) => [...prev, res.prediction]);
  };

  const handleSendChat = async (text) => {
    await api.sendChat(matchId, text);
  };

  const handleSimulateBall = async () => {
    setSimulating(true);
    try {
      await api.simulateBall(matchId);
    } finally {
      setSimulating(false);
    }
  };

  const handleAskQuestion = async (questionText) => {
    setAskLoading(true);
    setAskError('');
    try {
      const res = await api.askMatch(matchId, questionText);
      setAskHistory((prev) => [{ q: questionText, a: res.answer }, ...prev]);
    } catch (err) {
      setAskError(err.message);
    } finally {
      setAskLoading(false);
    }
  };

  const handleAskFromBar = (questionText) => {
    setMobileTab('ask');
    void handleAskQuestion(questionText);
  };

  const handleTabKeyDown = (e, idx) => {
    if (e.key === 'ArrowRight') {
      const nextIdx = (idx + 1) % MOBILE_TABS.length;
      setMobileTab(MOBILE_TABS[nextIdx].id);
      tabRefs.current[nextIdx]?.focus();
    } else if (e.key === 'ArrowLeft') {
      const prevIdx = (idx - 1 + MOBILE_TABS.length) % MOBILE_TABS.length;
      setMobileTab(MOBILE_TABS[prevIdx].id);
      tabRefs.current[prevIdx]?.focus();
    }
  };

  return (
    <div
      className="min-h-screen pb-20 lg:pb-0"
      data-team={match?.scoreboard?.battingTeam}
    >
      <ScoreboardHeader
        match={match}
        balls={balls}
        streamStatus={streamStatus}
        user={user}
        onOpenAuth={() => setAuthOpen(true)}
        onLogout={handleLogout}
        wicketAlertsEnabled={wicketAlertsEnabled}
        onToggleWicketAlerts={handleToggleWicketAlerts}
        onSimulateBall={handleSimulateBall}
        simulating={simulating}
        onAskFromBar={handleAskFromBar}
      />

      <nav aria-label="Match centre sections" className="mob-tabs lg:hidden">
        <div role="tablist" className="mob-tabs__in">
          {MOBILE_TABS.map((tab, idx) => {
            const selected = mobileTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                id={`tab-${tab.id}`}
                role="tab"
                type="button"
                tabIndex={selected ? 0 : -1}
                aria-selected={selected}
                aria-controls={`panel-${tab.id}`}
                onClick={() => setMobileTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                className={`mob-tab ${selected ? 'mob-tab--active' : ''}`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </nav>

      <main className="wrap">
        {loadError && (
          <div role="status" className="notice-warn mt-4">
            {loadError}
          </div>
        )}

        <div className="board">
          <div
            id="panel-live"
            className={mobileTab === 'live' ? 'block' : 'hidden lg:block'}
          >
            <LiveFeedTab
              balls={balls}
              match={match}
              loading={loading && balls.length === 0}
            />
          </div>

          <div className="board__rail">
            <div
              id="panel-predict"
              className={mobileTab === 'predict' ? 'block' : 'hidden lg:block'}
            >
              <PredictionsTab
                match={match}
                balls={balls}
                user={user}
                myPredictions={myPredictions}
                leaderboard={leaderboard}
                onPlacePrediction={handlePlacePrediction}
                onOpenAuth={() => setAuthOpen(true)}
              />
            </div>

            <div
              id="panel-chat"
              className={mobileTab === 'chat' ? 'block' : 'hidden lg:block'}
            >
              <ChatTab
                messages={chatMessages}
                user={user}
                onSendChat={handleSendChat}
                onOpenAuth={() => setAuthOpen(true)}
              />
            </div>

            <div
              id="panel-ask"
              className={mobileTab === 'ask' ? 'block' : 'hidden lg:block'}
            >
              <AskTab
                history={askHistory}
                loading={askLoading}
                error={askError}
                onAskQuestion={handleAskQuestion}
              />
            </div>
          </div>
        </div>
      </main>

      <AuthDialog
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onSuccess={(res) => handleAuthSuccess(res.token, res.user)}
      />
    </div>
  );
}
