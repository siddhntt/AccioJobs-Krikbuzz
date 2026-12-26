import { Lock } from 'lucide-react';
import { useState } from 'react';

const BUCKETS = [
  { id: '0-5', label: '0 to 5 runs' },
  { id: '6-10', label: '6 to 10 runs' },
  { id: '11+', label: '11+ runs' },
];

export function PredictionsTab({
  match,
  balls,
  user,
  myPredictions,
  leaderboard,
  onPlacePrediction,
  onOpenAuth,
}) {
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const currentInnings = match?.innings ?? 1;
  const oversLimit = match?.oversLimit ?? 5;

  const highestStartedOver = balls
    .filter((b) => b.cycle === match?.cycle && b.innings === currentInnings)
    .reduce((max, b) => Math.max(max, b.over), 0);

  const nextOpenOver = highestStartedOver + 1;
  const canPredictCurrentInnings =
    match?.status !== 'completed' && nextOpenOver <= oversLimit;

  const targetInnings = canPredictCurrentInnings
    ? currentInnings
    : currentInnings === 1
      ? 2
      : 1;
  const targetOver = canPredictCurrentInnings ? nextOpenOver : 1;
  const isPredictionWindowOpen =
    match?.status !== 'completed' &&
    (canPredictCurrentInnings || currentInnings === 1);

  const existingForNext = myPredictions.find(
    (p) => p.innings === targetInnings && p.over === targetOver,
  );

  const handlePredict = async (bucket) => {
    if (!user) {
      onOpenAuth();
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      await onPlacePrediction({
        innings: targetInnings,
        over: targetOver,
        bucket,
      });
      setFeedback({
        type: 'success',
        text: `Locked ${bucket} for innings ${targetInnings}, over ${targetOver}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err.message || 'Prediction failed',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="rail-stack">
      <section aria-label="Over predictions" className="section-rule">
        <div className="section-head">
          <h2>Over prediction</h2>
          {isPredictionWindowOpen ? (
            <span className="state-open">
              Open for innings {targetInnings}, over {targetOver}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" /> Closed
            </span>
          )}
        </div>

        <p className="text-sm muted">
          10 points for exact bucket, 3 points for the adjacent bucket. Locks
          when the over starts.
        </p>

        {!user && (
          <div className="callout">
            <span className="text-sm">Sign in to predict the next over.</span>
            <button
              type="button"
              onClick={onOpenAuth}
              className="btn btn--s btn--primary shrink-0"
            >
              Sign in
            </button>
          </div>
        )}

        {isPredictionWindowOpen && (
          <div className="picks">
            {BUCKETS.map((b) => {
              const selected = existingForNext?.bucket === b.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  disabled={submitting || Boolean(existingForNext)}
                  onClick={() => handlePredict(b.id)}
                  aria-label={b.label}
                  aria-pressed={selected}
                  className={`pick ${selected ? 'pick--on' : ''}`}
                >
                  <span className="pick__num">{b.id}</span>
                  <span className="pick__unit">runs</span>
                </button>
              );
            })}
          </div>
        )}

        {feedback && (
          <p
            role="alert"
            className={
              feedback.type === 'error' ? 'notice-error' : 'notice-success'
            }
          >
            {feedback.text}
          </p>
        )}

        {myPredictions.length > 0 && (
          <ul className="slips">
            {myPredictions.map((p) => (
              <li key={p.id}>
                <span>
                  Innings {p.innings}, over {p.over}: {p.bucket} runs
                </span>
                {p.status === 'scored' ? (
                  <span className={(p.points ?? 0) > 0 ? 'won' : 'muted'}>
                    +{p.points}
                  </span>
                ) : (
                  <span className="muted">Waiting</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Prediction leaderboard" className="section-rule">
        <div className="section-head">
          <h2>Leaderboard</h2>
          <span>Cycle {match?.cycle ?? 1}</span>
        </div>

        {leaderboard.length === 0 ? (
          <p className="py-2 text-sm muted">
            No predictions scored yet in this cycle.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="splits-table">
              <caption className="sr-only">
                Match prediction standings for current cycle
              </caption>
              <thead>
                <tr>
                  <th scope="col">Pos</th>
                  <th scope="col">Fan</th>
                  <th scope="col" data-number="">
                    Exact
                  </th>
                  <th scope="col" data-number="">
                    Points
                  </th>
                </tr>
              </thead>
              <tbody>
                {leaderboard.map((row) => (
                  <tr
                    key={row.userId}
                    className={row.userId === user?.id ? 'is-latest' : ''}
                  >
                    <td className="muted">{row.rank}</td>
                    <th scope="row">{row.name}</th>
                    <td className="fig muted" data-number="">
                      {row.exactHits}/{row.predictionsCount}
                    </td>
                    <td className="fig font-semibold" data-number="">
                      {row.points}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
