import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Poster } from '../components/Poster';
import { TierBadge } from '../components/TierBadge';
import { api } from '../lib/api';
import { VOTABLE_CATEGORIES, defaultCategory, findCategory } from '../lib/categories';
import { TIERS } from '../lib/tiers';
import type { BoardItem, BoardPosition, FriendProfile } from '../lib/types';

type View = 'ranking' | 'common' | 'suggestions';

function ItemTitle({ item }: { item: { id: string; title: string; subtitle: string | null } }) {
  return (
    <span className="row__title">
      <Link className="row__link" to={`/item/${item.id}`}>
        {item.title}
      </Link>
      {item.subtitle && <small>{item.subtitle}</small>}
    </span>
  );
}

function BoardRow({ item }: { item: BoardItem }) {
  return (
    <li className="row row--link">
      <span className="row__rank">{item.rank ?? '–'}</span>
      <Poster className="row__thumb" size="small" title={item.title} imageUrl={item.image_url} />
      <ItemTitle item={item} />
      <span className="row__stats">
        {item.wins}–{item.matches - item.wins}
      </span>
      <span className="row__score">{item.score}</span>
    </li>
  );
}

function Position({ p }: { p: BoardPosition }) {
  return (
    <span className="pos">
      {p.tier ? <TierBadge tier={p.tier} /> : <span className="tier tier--none">?</span>}
      <span className="pos__score">{p.score}</span>
    </span>
  );
}

function Ranking({ items }: { items: BoardItem[] }) {
  const unrated = items.filter((i) => !i.tier);
  return (
    <>
      {TIERS.map(({ tier, label }) => {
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
                <BoardRow key={item.id} item={item} />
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
              <BoardRow key={item.id} item={item} />
            ))}
          </ol>
        </div>
      )}
    </>
  );
}

function Common({ profile }: { profile: FriendProfile }) {
  return (
    <>
      <p className="form-note">
        Items you both voted on, biggest disagreement first. The difference is {profile.name}’s score minus yours.
      </p>
      <ol className="ranking__list">
        <li className="row row--compare row--compare-head" aria-hidden="true">
          <span />
          <span />
          <span>You</span>
          <span>{profile.name}</span>
          <span>Diff</span>
        </li>
        {profile.common.map((c) => {
          const diff = c.theirs.score - c.mine.score;
          return (
            <li key={c.id} className="row row--compare">
              <Poster className="row__thumb" size="small" title={c.title} imageUrl={c.image_url} />
              <ItemTitle item={c} />
              <Position p={c.mine} />
              <Position p={c.theirs} />
              <span className={`diff ${diff > 0 ? 'delta--up' : diff < 0 ? 'delta--down' : ''}`}>
                {diff > 0 ? `+${diff}` : diff < 0 ? `−${-diff}` : '='}
              </span>
            </li>
          );
        })}
      </ol>
    </>
  );
}

/** /friend/:id — a fellow group member's ranking, what you have in common and what they would suggest. */
export function FriendPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const category = findCategory(params.get('category') ?? '') ?? defaultCategory();
  const view: View = (['common', 'suggestions'] as const).find((v) => v === params.get('view')) ?? 'ranking';
  const [profile, setProfile] = useState<FriendProfile | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setProfile(null);
    setError(null);
    let stale = false;
    api.getFriendProfile(id, category.slug).then(
      (p) => !stale && setProfile(p),
      (e: unknown) => !stale && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      stale = true;
    };
  }, [id, category.slug]);

  const set = (next: { category?: string; view?: View }) => {
    const p: Record<string, string> = {};
    const c = next.category ?? category.slug;
    const v = next.view ?? view;
    if (c !== defaultCategory().slug) p.category = c;
    if (v !== 'ranking') p.view = v;
    setParams(p, { replace: true });
  };

  if (error) {
    return (
      <p className="notice notice--error">
        {error} <Link to="/account">Back to your groups</Link>
      </p>
    );
  }
  if (!profile) return <p className="notice">Loading…</p>;

  const { taste } = profile;
  const views: { view: View; label: string; n: number }[] = [
    { view: 'ranking', label: 'Ranking', n: profile.ranking.length },
    { view: 'common', label: 'In common', n: profile.common.length },
    { view: 'suggestions', label: 'For you', n: profile.suggestions.length },
  ];

  return (
    <section className="ranking friend">
      <div className="ranking__head">
        <div>
          <h1>{profile.name}</h1>
          <p className="form-note">In {profile.groups.join(', ')}</p>
        </div>
        <div className="taste" title="Duels you both voted on: how often you picked the same winner">
          {taste.total > 0 ? (
            <>
              <strong>{Math.round((taste.same / taste.total) * 100)}%</strong>
              <small>
                taste match · {taste.total} shared {taste.total === 1 ? 'duel' : 'duels'}
              </small>
            </>
          ) : (
            <small>No shared duels yet</small>
          )}
        </div>
      </div>

      <div className="board-toggle" role="tablist" aria-label="Category">
        {VOTABLE_CATEGORIES.map((c) => (
          <button
            key={c.slug}
            type="button"
            role="tab"
            aria-selected={c.slug === category.slug}
            className={c.slug === category.slug ? 'active' : undefined}
            onClick={() => set({ category: c.slug })}
          >
            {c.name}
          </button>
        ))}
      </div>
      <div className="board-toggle" role="tablist" aria-label="View">
        {views.map((v) => (
          <button
            key={v.view}
            type="button"
            role="tab"
            aria-selected={view === v.view}
            className={view === v.view ? 'active' : undefined}
            onClick={() => set({ view: v.view })}
          >
            {v.label} <small>{v.n}</small>
          </button>
        ))}
      </div>

      {view === 'ranking' &&
        (profile.ranking.length === 0 ? (
          <p className="notice">{profile.name} hasn’t voted on any {category.name.toLowerCase()} yet.</p>
        ) : (
          <Ranking items={profile.ranking} />
        ))}

      {view === 'common' &&
        (profile.common.length === 0 ? (
          <p className="notice">No {category.name.toLowerCase()} you have both voted on yet.</p>
        ) : (
          <Common profile={profile} />
        ))}

      {view === 'suggestions' &&
        (profile.suggestions.length === 0 ? (
          <p className="notice">
            Nothing to suggest: you have voted on everything {profile.name} ranks highly (or they need more votes).
          </p>
        ) : (
          <>
            <p className="form-note">
              {profile.name} ranks these highly and you haven’t voted on them yet.
            </p>
            <ol className="ranking__list">
              {profile.suggestions.map((item) => (
                <li key={item.id} className="row row--link">
                  <span className="row__rank">{item.tier && <TierBadge tier={item.tier} />}</span>
                  <Poster className="row__thumb" size="small" title={item.title} imageUrl={item.image_url} />
                  <ItemTitle item={item} />
                  <span className="row__stats">their #{item.rank}</span>
                  <span className="row__score">{item.score}</span>
                </li>
              ))}
            </ol>
          </>
        ))}
    </section>
  );
}
