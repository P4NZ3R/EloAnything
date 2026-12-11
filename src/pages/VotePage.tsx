import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { useCoins } from '../components/CoinBadge';
import { DuelStats } from '../components/DuelStats';
import { SetupGate, type GateState } from '../components/SetupGate';
import { ItemCard, type Reveal } from '../components/ItemCard';
import { api } from '../lib/api';
import { findCategory, lowerName, type Category } from '../lib/categories';
import { pairKey } from '../lib/matchmaking';
import { posterSrc } from '../lib/posterUrl';
import type { Item, Matchup, VoteResult } from '../lib/types';

const REVEAL_MS = 1100;

function preloadImages(m: Matchup) {
  for (const item of m.items) if (item.image_url) new Image().src = posterSrc(item.image_url, 'large');
}

const NUDGE_VOTES = 20;
const NUDGE_KEY = 'eloanything.saveNudgeDismissed';

/** Guests with enough votes: a reminder to attach an email so the progress is not lost. */
function SaveNudge() {
  const coins = useCoins();
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(NUDGE_KEY) !== null);
  if (dismissed || !coins?.guest || coins.votes < NUDGE_VOTES || api.mode === 'mock') return null;
  return (
    <p className="nudge">
      <span>
        {coins.votes} votes so far. <Link to="/account">Add your email</Link> to keep them on any device.
      </span>
      <button
        type="button"
        className="ghost"
        aria-label="Dismiss"
        onClick={() => {
          localStorage.setItem(NUDGE_KEY, '1');
          setDismissed(true);
        }}
      >
        ✕
      </button>
    </p>
  );
}

/** /vote/:category — the daily "which have you seen?" grid first when needed, then the duels. */
export function VotePage() {
  const { category: slug } = useParams();
  const category = findCategory(slug);
  const [params] = useSearchParams();
  const review = params.has('review'); // from the Account page: "Review what you've seen"
  if (!category) return <Navigate to="/" replace />;
  return (
    <SetupGate key={`${category.slug}${review}`} category={category} review={review}>
      {(gate) => (
        <>
          <SaveNudge />
          <Duel key={gate.round} category={category} gate={gate} />
        </>
      )}
    </SetupGate>
  );
}

const NO_PAIRS = 'No new pairs left';
const pairOf = (m: Matchup) => pairKey(m.items[0].id, m.items[1].id);

/** Every pair of the items you've seen is voted: ask for more items to mark. */
function OutOfPairs({ category, gate }: { category: Category; gate: GateState }) {
  const name = lowerName(category);
  return (
    <div className="panel out-of-pairs">
      <p>
        <strong>
          You’ve voted every pair of the {name} you’ve {category.seenWord}.
        </strong>
      </p>
      {gate.noMore ? (
        <p className="form-note">Nothing left to mark: new {name} will show up here when they’re added.</p>
      ) : (
        <>
          <p className="form-note">Mark more {name} you’ve {category.seenWord} to get new duels.</p>
          <button type="button" className="button" onClick={gate.more}>
            Show me 100 more
          </button>
        </>
      )}
    </div>
  );
}

function Duel({ category, gate }: { category: Category; gate: GateState }) {
  const [matchup, setMatchup] = useState<Matchup | null>(null);
  const [result, setResult] = useState<VoteResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [votes, setVotes] = useState(0);
  /** the previous duel and its result, shown under the next one */
  const [last, setLast] = useState<{ result: VoteResult; winner: Item; loser: Item } | null>(null);
  const next = useRef<Promise<Matchup> | null>(null);
  /** the pair on screen: a prefetched matchup is asked for before it is voted, so it may be the same pair */
  const shown = useRef<string | null>(null);

  const fetchNext = useCallback(() => {
    if (!category) return;
    const p = api.getMatchup(category.slug);
    p.then(preloadImages, () => {});
    next.current = p;
  }, [category]);

  /** Show the next matchup. `excludeId`: drop a prefetched pair that contains this item. */
  const advance = useCallback(
    async (excludeId?: string) => {
      if (!category) return;
      try {
        let m = await (next.current ?? api.getMatchup(category.slug));
        if ((excludeId && m.items.some((i) => i.id === excludeId)) || pairOf(m) === shown.current) {
          m = await api.getMatchup(category.slug);
        }
        shown.current = pairOf(m);
        setMatchup(m);
        setResult(null);
        setError(null);
        fetchNext();
      } catch (e) {
        next.current = null;
        setMatchup(null);
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [category, fetchNext],
  );

  useEffect(() => {
    next.current = null;
    setMatchup(null);
    void advance();
  }, [advance]);

  const canAct = !!matchup && !busy && !result;

  const pick = useCallback(
    async (winnerId: string) => {
      if (!matchup || !canAct) return;
      setBusy(true);
      try {
        const r = await api.vote(matchup.matchup_id, winnerId);
        setResult(r);
        setVotes((v) => v + 1);
        const byId = (id: string) => matchup.items.find((i) => i.id === id)!;
        setLast({ result: r, winner: byId(r.winner_id), loser: byId(r.loser_id) });
        setTimeout(() => void advance(), REVEAL_MS);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        next.current = null;
        void advance();
      }
    },
    [matchup, canAct, advance],
  );

  const notSeen = useCallback(
    async (itemId: string) => {
      if (!canAct) return;
      setBusy(true);
      try {
        await api.markUnseen(itemId);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
      void advance(itemId);
    },
    [canAct, advance],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!matchup || e.target instanceof HTMLInputElement) return;
      if (e.key === 'ArrowLeft' || e.key === '1') void pick(matchup.items[0].id);
      else if (e.key === 'ArrowRight' || e.key === '2') void pick(matchup.items[1].id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [matchup, pick]);

  if (!category) return <Navigate to="/" replace />;

  const revealFor = (id: string): Reveal | null => {
    if (!result) return null;
    return id === result.winner_id
      ? { score: result.winner_score, delta: result.delta }
      : { score: result.loser_score, delta: -result.delta };
  };

  return (
    <section className="vote">
      <h1 className="vote__question">{category.question}</h1>

      {error?.startsWith(NO_PAIRS) ? (
        <OutOfPairs category={category} gate={gate} />
      ) : (
        error && <p className="notice notice--error">{error}</p>
      )}

      {matchup ? (
        <div className="duel" key={matchup.matchup_id}>
          {matchup.items.map((item, i) => (
            <div className="slot" key={item.id}>
              <ItemCard
                item={item}
                side={i === 0 ? 'left' : 'right'}
                disabled={!canAct}
                reveal={revealFor(item.id)}
                onPick={() => void pick(item.id)}
              />
              <button
                type="button"
                className="ghost"
                disabled={!canAct}
                onClick={() => void notSeen(item.id)}
                title="You won't be asked about it again"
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
      ) : (
        !error && <div className="duel duel--loading" aria-busy="true" />
      )}

      {last && (
        <div className="vote__last">
          <small>Your last duel</small>
          <DuelStats stats={last.result.stats} winner={last.winner} loser={last.loser} />
        </div>
      )}

      <p className="vote__footer">
        <span>
          {votes} vote{votes === 1 ? '' : 's'} this session
        </span>
        <span className="hint">← → vote</span>
        <Link to={`/ranking/${category.slug}`}>See the ranking →</Link>
      </p>
    </section>
  );
}
