import { useState } from 'react';
import { api } from '../lib/api';
import { lowerName, type Category } from '../lib/categories';
import type { Setup } from '../lib/types';
import { Poster } from './Poster';

const FEW = 10;

/** Lower case without accents, for the search box. */
const fold = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

interface Props {
  category: Category;
  setup: Setup;
  /** coins this grid pays (the first of the day), null = none */
  reward: number | null;
  onDone: () => void;
}

/** "Which have you seen?": tick the items you know; only those come up in votes (the answers can be changed). */
export function SetupGrid({ category, setup, reward, onDone }: Props) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(setup.items.filter((i) => i.seen).map((i) => i.id)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const word = category.seenWord;
  const name = lowerName(category);
  const review = setup.mode === 'review';
  const [query, setQuery] = useState('');
  const q = fold(query.trim());
  const visible = q ? setup.items.filter((i) => fold(i.title).includes(q)) : setup.items;

  const toggle = (id: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const finish = async (skip = false) => {
    if (skip && review) return onDone(); // cancel: nothing changes
    setBusy(true);
    try {
      await api.finishSetup(category.slug, skip ? [] : setup.items.map((i) => i.id), skip ? [] : [...picked], review);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <section className="setup">
      <h1>{`Which ${name} have you ${word}?`}</h1>
      <p className="form-note">
        {review
          ? `Ticked = you’ve ${word} it. Untick what you haven’t, tick what you have: unticked ones won’t come up in your votes.`
          : `Tap the ones you’ve ${word}: only those come up in your votes. You can change your answers on the Account page.`}
        {!review && reward ? ` First grid of the day: +${reward} coins.` : ''}
      </p>

      <div className="setup__tools">
        {/* with a search, these act on the matching items only */}
        <button type="button" className="ghost" onClick={() => setPicked((p) => new Set([...p, ...visible.map((i) => i.id)]))}>
          Select all
        </button>
        <button
          type="button"
          className="ghost"
          onClick={() => setPicked((p) => new Set([...p].filter((id) => !visible.some((i) => i.id === id))))}
        >
          Clear
        </button>
        <span className="setup__count">{picked.size} selected</span>
      </div>

      {review && (
        <input
          className="search"
          type="search"
          placeholder={`Search ${setup.items.length} ${name}…`}
          aria-label={`Search ${name}`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {visible.length === 0 && <p className="notice">No {name} match “{query.trim()}”.</p>}

      <ul className="setup__grid">
        {visible.map((item) => {
          const on = picked.has(item.id);
          return (
            <li key={item.id}>
              <button
                type="button"
                className={`setup__tile${on ? ' setup__tile--on' : ''}`}
                aria-pressed={on}
                onClick={() => toggle(item.id)}
              >
                <Poster size="small" title={item.title} imageUrl={item.image_url} />
                <span className="setup__title">{item.title}</span>
                {on && (
                  <span className="setup__check" aria-hidden>
                    ✓
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>

      <div className="setup__bar">
        {!review && picked.size < FEW && (
          <small className="form-note">
            With fewer than {FEW} you’ll run out of duels quickly (you can ask for more any time).
          </small>
        )}
        {error && <small className="form-note form-note--error">{error}</small>}
        <div className="setup__actions">
          <button type="button" className="ghost" disabled={busy} onClick={() => void finish(true)}>
            {review ? 'Cancel' : 'Later'}
          </button>
          <button type="button" className="button" disabled={busy} onClick={() => void finish()}>
            {review ? `Save (${picked.size})` : `Done (${picked.size})`}
          </button>
        </div>
      </div>
    </section>
  );
}
