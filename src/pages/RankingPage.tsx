import { useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { Poster } from '../components/Poster';
import { TierBadge } from '../components/TierBadge';
import { api } from '../lib/api';
import { findCategory } from '../lib/categories';
import { TIERS } from '../lib/tiers';
import type { RankedItem } from '../lib/types';

function Row({ item }: { item: RankedItem }) {
  return (
    <li className="row">
      <span className="row__rank">{item.rank ?? '–'}</span>
      <Poster className="row__thumb" title={item.title} imageUrl={item.image_url} />
      <span className="row__title">
        {item.title}
        {item.subtitle && <small>{item.subtitle}</small>}
      </span>
      <span className="row__stats">
        {item.matches > 0
          ? `${item.wins}–${item.matches - item.wins} · ${Math.round((item.wins / item.matches) * 100)}%`
          : 'no votes yet'}
      </span>
      <span className="row__score">{item.score}</span>
    </li>
  );
}

export function RankingPage() {
  const { category: slug } = useParams();
  const category = findCategory(slug);
  const [items, setItems] = useState<RankedItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!category) return;
    setItems(null);
    api.getLeaderboard(category.slug).then(setItems, (e: unknown) =>
      setError(e instanceof Error ? e.message : String(e)),
    );
  }, [category]);

  if (!category) return <Navigate to="/" replace />;

  const total = items?.reduce((s, i) => s + i.score, 0) ?? 0;
  const unrated = items?.filter((i) => !i.tier) ?? [];

  return (
    <section className="ranking">
      <div className="ranking__head">
        <h1>{category.name} ranking</h1>
        <Link className="button" to={`/vote/${category.slug}`}>
          Vote
        </Link>
      </div>

      {error && <p className="notice notice--error">{error}</p>}
      {!items && !error && <p className="notice">Loading…</p>}
      {items && items.length === 0 && <p className="notice">No items yet.</p>}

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
            <small>{unrated.length}</small>
          </h2>
          <ol className="ranking__list">
            {unrated.map((item) => (
              <Row key={item.id} item={item} />
            ))}
          </ol>
        </div>
      )}

      {items && items.length > 0 && (
        <p className="ranking__total">
          {items.length} items · {total.toLocaleString()} points in play
        </p>
      )}
    </section>
  );
}
