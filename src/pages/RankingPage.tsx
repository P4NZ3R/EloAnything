import { useEffect, useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { Poster } from '../components/Poster';
import { TierBadge } from '../components/TierBadge';
import { api } from '../lib/api';
import { findCategory } from '../lib/categories';
import { TIERS } from '../lib/tiers';
import type { Board, Group, RankedItem } from '../lib/types';

/** ▲3 / ▼2 / NEW compared with the latest daily snapshot (global board). */
function Movement({ item }: { item: RankedItem }) {
  if (item.rank === null || item.prev_day === null) return null;
  if (item.prev_rank === null) return <span className="move move--new" title="Newly ranked since yesterday">NEW</span>;
  const d = item.prev_rank - item.rank;
  if (d === 0) return null;
  return (
    <span
      className={`move ${d > 0 ? 'move--up' : 'move--down'}`}
      title={`${d > 0 ? 'Up' : 'Down'} ${Math.abs(d)} since yesterday (was #${item.prev_rank})`}
    >
      {d > 0 ? '▲' : '▼'}
      {Math.abs(d)}
    </span>
  );
}

function Row({ item }: { item: RankedItem }) {
  return (
    <li className="row row--link">
      <span className="row__rank">
        {item.rank ?? '–'}
        <Movement item={item} />
      </span>
      <Poster className="row__thumb" size="small" title={item.title} imageUrl={item.image_url} />
      <span className="row__title">
        <Link className="row__link" to={`/item/${item.id}`}>
          {item.title}
        </Link>
        {item.subtitle && <small>{item.subtitle}</small>}
      </span>
      <span className="row__stats">
        {item.matches === 0
          ? 'no votes yet'
          : item.rank === null
            ? `${item.matches} / ${item.min_matches} matches`
            : `${item.wins}–${item.matches - item.wins} · ${Math.round((item.wins / item.matches) * 100)}%`}
      </span>
      <span className="row__score">{item.score}</span>
    </li>
  );
}

export function RankingPage() {
  const { category: slug } = useParams();
  const category = findCategory(slug);
  const [params, setParams] = useSearchParams();
  const raw = params.get('board') ?? '';
  const board: Board = raw === 'mine' ? 'mine' : raw.startsWith('group:') ? (raw as Board) : 'global';
  const [groups, setGroups] = useState<Group[]>([]);
  useEffect(() => {
    api.listGroups().then(setGroups, () => {});
  }, []);
  const group = groups.find((g) => board === `group:${g.id}`);
  const boards: { board: Board; label: string }[] = [
    { board: 'global', label: 'Everyone' },
    { board: 'mine', label: 'Mine' },
    ...groups.map((g) => ({ board: `group:${g.id}` as Board, label: g.name })),
  ];
  const [items, setItems] = useState<RankedItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!category) return;
    setItems(null);
    setError(null);
    let stale = false;
    api.getLeaderboard(category.slug, board).then(
      (rows) => !stale && setItems(rows),
      (e: unknown) => !stale && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      stale = true;
    };
  }, [category, board]);

  if (!category) return <Navigate to="/" replace />;

  const total = items?.reduce((s, i) => s + i.score, 0) ?? 0;
  const unrated = items?.filter((i) => !i.tier) ?? [];

  return (
    <section className="ranking">
      <div className="ranking__head">
        <h1>
          {board === 'mine'
            ? `My ${category.name} ranking`
            : group
              ? `${group.name}: ${category.name}`
              : `${category.name} ranking`}
        </h1>
        <Link className="button" to={`/vote/${category.slug}`}>
          Vote
        </Link>
      </div>

      <div className="board-toggle" role="tablist" aria-label="Leaderboard">
        {boards.map((b) => (
          <button
            key={b.board}
            type="button"
            role="tab"
            aria-selected={board === b.board}
            className={board === b.board ? 'active' : undefined}
            onClick={() => setParams(b.board === 'global' ? {} : { board: b.board }, { replace: true })}
          >
            {b.label}
          </button>
        ))}
      </div>

      {error && <p className="notice notice--error">{error}</p>}
      {!items && !error && <p className="notice">Loading…</p>}
      {items && items.length === 0 && <p className="notice">No items yet.</p>}
      {board === 'mine' && items && items.length > 0 && items.every((i) => !i.tier) && (
        <p className="notice">
          Your own ranking fills up as you vote. <Link to={`/vote/${category.slug}`}>Start voting</Link>
        </p>
      )}

      {items &&
        TIERS.map(({ tier, label }) => {
          const group = items.filter((i) => i.tier === tier);
          if (group.length === 0) return null;
          return (
            <div className="tier-group" key={tier}>
              <h2 className="tier-group__head">
                <TierBadge tier={tier} />
                <span>{label}</span>
                <small>{group.length}</small>
              </h2>
              <ol className="ranking__list">
                {group.map((item) => (
                  <Row key={item.id} item={item} />
                ))}
              </ol>
            </div>
          );
        })}

      {unrated.length > 0 && (
        <div className="tier-group">
          <h2 className="tier-group__head">
            <span className="tier tier--none">?</span>
            <span>Not ranked yet</span>
            <small>
              {unrated.length} · needs {unrated[0].min_matches} matches
            </small>
          </h2>
          <ol className="ranking__list">
            {unrated.map((item) => (
              <Row key={item.id} item={item} />
            ))}
          </ol>
        </div>
      )}

      <p className="ranking__total">
        Missing something? <Link to="/suggest">Suggest a film or series →</Link>
      </p>

      {items && items.length > 0 && (
        <p className="ranking__total">
          {items.length} items · {total.toLocaleString()} points in play
        </p>
      )}
    </section>
  );
}
