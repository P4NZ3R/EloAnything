import { useCallback, useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { DuelStats } from '../components/DuelStats';
import { ItemCard, type Reveal } from '../components/ItemCard';
import { Poster } from '../components/Poster';
import { SetupGate } from '../components/SetupGate';
import { api } from '../lib/api';
import { findCategory } from '../lib/categories';
import { msUntilNextDay } from '../lib/daily';
import { announceStreak } from '../lib/events';
import type { DailyDuel, DailySet, VoteResult } from '../lib/types';


function untilNext() {
  const m = Math.ceil(msUntilNextDay() / 60_000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}

function Summary({ duel }: { duel: DailyDuel }) {
  const [a, b] = duel.items;
  const pick = duel.my_pick;
  const other = pick === a.id ? b : a;
  return (
    <li className={`daily-row daily-row--${duel.status}`}>
      {duel.items.map((item) => (
        <span key={item.id} className={`daily-row__item${pick === item.id ? ' daily-row__item--pick' : ''}`}>
          <Poster className="row__thumb" size="small" title={item.title} imageUrl={item.image_url} />
          <span>{item.title}</span>
        </span>
      ))}
      <span className="daily-row__result">
        {duel.status === 'skipped'
          ? 'skipped'
          : duel.stats && pick
            ? duel.stats.pair_votes > 1
              ? `${Math.round((duel.stats.pair_winner_votes / duel.stats.pair_votes) * 100)}% agree · ${duel.stats.pair_votes} votes`
              : `first vote · over ${other.title}`
            : ''}
      </span>
    </li>
  );
}

/** /daily/:category — the daily "which have you seen?" grid first when needed, then today's duels. */
export function DailyPage() {
  const { category: slug } = useParams();
  const category = findCategory(slug);
  if (!category) return <Navigate to="/" replace />;
  return (
    <SetupGate key={category.slug} category={category}>
      {(gate) => <DailyDuels key={gate.round} />}
    </SetupGate>
  );
}

function DailyDuels() {
  const { category: slug } = useParams();
  const category = findCategory(slug);

  const [daily, setDaily] = useState<DailySet | null>(null);
  const [current, setCurrent] = useState<DailyDuel | null>(null);
  const [result, setResult] = useState<VoteResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const show = useCallback((d: DailySet) => {
    setDaily(d);
    setCurrent(d.duels.find((x) => x.status === 'pending') ?? null);
    setResult(null);
    announceStreak(d.streak);
  }, []);

  const load = useCallback(() => {
    if (!category) return;
    setError(null);
    api.getDaily(category.slug).then(show, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [category, show]);

  useEffect(() => {
    setDaily(null);
    load();
  }, [load]);

  const [after, setAfter] = useState<DailySet | null>(null);

  const pick = useCallback(
    async (winnerId: string) => {
      if (!category || !current || busy || result) return;
      setBusy(true);
      try {
        const r = await api.voteDaily(category.slug, current.slot, winnerId);
        setResult(r.vote);
        setAfter(r.daily);
        setDaily(r.daily);
        announceStreak(r.daily.streak);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        load();
      } finally {
        setBusy(false);
      }
    },
    [category, current, busy, result, load],
  );

  const next = useCallback(() => {
    if (after) show(after);
    setAfter(null);
  }, [after, show]);

  const notSeen = useCallback(
    async (itemId: string) => {
      if (busy || result) return;
      setBusy(true);
      try {
        await api.markUnseen(itemId);
        load();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [busy, result, load],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!current || e.target instanceof HTMLInputElement) return;
      if (result && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        next();
      } else if (!result && (e.key === 'ArrowLeft' || e.key === '1')) void pick(current.items[0].id);
      else if (!result && (e.key === 'ArrowRight' || e.key === '2')) void pick(current.items[1].id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current, result, pick, next]);

  if (!category) return <Navigate to="/" replace />;

  const revealFor = (id: string): Reveal | null => {
    if (!result) return null;
    return id === result.winner_id
      ? { score: result.winner_score, delta: result.delta }
      : { score: result.loser_score, delta: -result.delta };
  };

  const counted = daily?.duels.filter((d) => d.status !== 'skipped').length ?? 0;
  const voted = daily?.duels.filter((d) => d.status === 'voted').length ?? 0;

  return (
    <section className="vote daily">
      <h1 className="vote__question">Daily {category.name.toLowerCase()} duels</h1>
      <p className="daily__sub">The same duels for everyone today · new set in {untilNext()} (midnight Italian time)</p>

      {daily && (
        <ol className="daily__progress" aria-label={`${voted} of ${counted} voted`}>
          {daily.duels.map((d) => (
            <li
              key={d.slot}
              className={`dot dot--${d.status}${current?.slot === d.slot ? ' dot--current' : ''}`}
              title={`Duel ${d.slot}: ${d.status}`}
            />
          ))}
        </ol>
      )}

      {error && <p className="notice notice--error">{error}</p>}
      {!daily && !error && <div className="duel duel--loading" aria-busy="true" />}
      {daily && daily.duels.length === 0 && <p className="notice">No daily duels today.</p>}

      {current && (
        <>
          {result && (
            <div className="daily__after">
              <DuelStats
                stats={result.stats}
                winner={current.items.find((i) => i.id === result.winner_id)!}
                loser={current.items.find((i) => i.id === result.loser_id)!}
              />
              <button type="button" className="button" onClick={next} autoFocus>
                {after?.duels.some((d) => d.status === 'pending') ? 'Next duel →' : 'See today’s results'}
              </button>
            </div>
          )}
          <div className="duel" key={current.slot}>
            {current.items.map((item, i) => (
              <div className="slot" key={item.id}>
                <ItemCard
                  item={item}
                  side={i === 0 ? 'left' : 'right'}
                  disabled={busy || !!result}
                  reveal={revealFor(item.id)}
                  onPick={() => void pick(item.id)}
                />
                <button
                  type="button"
                  className="ghost"
                  disabled={busy || !!result}
                  onClick={() => void notSeen(item.id)}
                  title="Skips this duel; you won't be asked about it again"
                  aria-label={`Not ${category.seenWord}: ${item.title}`}
                >
                  Not {category.seenWord}
                </button>
              </div>
            ))}
            <span className="duel__vs" aria-hidden>
              VS
            </span>
          </div>

        </>
      )}

      {daily && !current && daily.duels.length > 0 && (
        <div className="daily__done">
          {daily.done ? (
            <p className="daily__streak">
              <span aria-hidden>🔥</span> Daily set complete · streak {daily.streak.current} day
              {daily.streak.current === 1 ? '' : 's'}
              {daily.streak.best > daily.streak.current && <small> (best {daily.streak.best})</small>}
            </p>
          ) : (
            <p className="notice">You marked every duel as not {category.seenWord} today.</p>
          )}
          <ol className="daily__list">
            {daily.duels.map((d) => (
              <Summary key={d.slot} duel={d} />
            ))}
          </ol>
          <p className="vote__footer">
            <Link to={`/vote/${category.slug}`}>Keep voting →</Link>
            <Link to={`/ranking/${category.slug}`}>See the ranking →</Link>
          </p>
        </div>
      )}
    </section>
  );
}
