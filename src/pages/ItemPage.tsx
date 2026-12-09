import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Poster } from '../components/Poster';
import { ScoreChart } from '../components/ScoreChart';
import { TierBadge } from '../components/TierBadge';
import { api } from '../lib/api';
import { findCategory } from '../lib/categories';
import type { BoardStats, ItemPage as ItemData } from '../lib/types';

const pct = (w: number, m: number) => (m > 0 ? Math.round((w / m) * 100) : 0);

function Board({ label, s, link }: { label: string; s: BoardStats; link: string }) {
  return (
    <Link className="board-row" to={link}>
      <span className="board-row__label">{label}</span>
      <span className="board-row__rank">
        {s.rank !== null ? (
          <>
            {s.tier && <TierBadge tier={s.tier} />} #{s.rank}
          </>
        ) : (
          <small>
            {s.matches} / {s.min_matches} matches
          </small>
        )}
      </span>
      <span className="board-row__record">
        {s.wins}–{s.matches - s.wins}
        {s.matches > 0 && ` · ${pct(s.wins, s.matches)}%`}
      </span>
      <span className="board-row__score">{s.score}</span>
    </Link>
  );
}

/** /item/:id — one item's stats. */
export function ItemPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [item, setItem] = useState<ItemData | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setItem(undefined);
    api.getItem(id).then(setItem, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [id]);

  if (error) return <p className="notice notice--error">{error}</p>;
  if (item === undefined) return <p className="notice">Loading…</p>;
  if (item === null) return <p className="notice">This item does not exist. <Link to="/">Back to voting</Link></p>;

  const category = findCategory(item.category_slug);
  const g = item.global;
  const move = g.rank !== null && g.prev_day ? (g.prev_rank === null ? 'new' : g.prev_rank - g.rank) : 0;
  const points = [...item.history.map((h) => ({ day: h.day, score: h.score })), { day: 'now', score: g.score }];
  const wiki = item.external_id?.startsWith('Q')
    ? `https://www.wikidata.org/wiki/Special:GoToLinkedPage/enwiki/${item.external_id}`
    : null;

  return (
    <section className="item-page">
      <button type="button" className="ghost item-page__back" onClick={() => navigate(-1)}>
        ← Back
      </button>

      <div className="item-page__head">
        <Poster className="item-page__poster" title={item.title} imageUrl={item.image_url} />
        <div className="item-page__info">
          <small>{category?.name ?? item.category_slug}</small>
          <h1>{item.title}</h1>
          {item.subtitle && <p className="item-page__sub">{item.subtitle}</p>}

          <div className="item-page__hero">
            <span className="item-page__score">{g.score}</span>
            {g.rank !== null ? (
              <span className="item-page__rank">
                {g.tier && <TierBadge tier={g.tier} />} #{g.rank} of {g.ranked}
                {move === 'new' && <span className="move move--new"> NEW</span>}
                {typeof move === 'number' && move !== 0 && (
                  <span className={`move ${move > 0 ? 'move--up' : 'move--down'}`}>
                    {' '}
                    {move > 0 ? '▲' : '▼'}
                    {Math.abs(move)}
                  </span>
                )}
              </span>
            ) : (
              <span className="item-page__rank">
                Not ranked yet · {g.matches} / {g.min_matches} matches
              </span>
            )}
          </div>
          <p className="item-page__record">
            {g.matches} match{g.matches === 1 ? '' : 'es'} · {g.wins} won · {g.matches - g.wins} lost
            {g.matches > 0 && ` · ${pct(g.wins, g.matches)}% win rate`}
          </p>
          {wiki && (
            <a href={wiki} target="_blank" rel="noreferrer">
              Read on Wikipedia →
            </a>
          )}
        </div>
      </div>

      <h2>Score over time</h2>
      {points.length >= 2 ? (
        <ScoreChart points={points} />
      ) : (
        <p className="notice">The history starts the day after its first votes: one point per day.</p>
      )}

      <h2>Leaderboards</h2>
      <div className="board-rows">
        <Board label="Everyone" s={g} link={`/ranking/${item.category_slug}`} />
        {item.mine && <Board label="Mine" s={item.mine} link={`/ranking/${item.category_slug}?board=mine`} />}
        {item.groups.map((gr) => (
          <Board key={gr.group_id} label={gr.name} s={gr} link={`/ranking/${item.category_slug}?board=group:${gr.group_id}`} />
        ))}
      </div>
      {!item.mine && <p className="form-note">You haven’t voted on it yet.</p>}
    </section>
  );
}
