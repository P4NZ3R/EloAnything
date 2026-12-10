import { useState } from 'react';
import { api } from '../lib/api';
import { lowerName, type Category } from '../lib/categories';
import type { Setup } from '../lib/types';
import { Poster } from './Poster';

const FEW = 10;

interface Props {
  category: Category;
  setup: Setup;
  /** coins paid for a first grid (shown in the intro) */
  reward: number | null;
  onDone: () => void;
}

/** "Which have you seen?": tick the items you know; the others are hidden from your votes (restorable). */
export function SetupGrid({ category, setup, reward, onDone }: Props) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(setup.items.filter((i) => i.seen).map((i) => i.id)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const word = category.seenWord;
  const name = lowerName(category);
  const first = setup.mode === 'first';
  const review = setup.mode === 'review';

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
      <h1>{setup.mode === 'new' ? `New ${name}: which have you ${word}?` : `Which ${name} have you ${word}?`}</h1>
      <p className="form-note">
        {review
          ? `Ticked = you’ve ${word} it. Untick what you haven’t, tick what you have: unticked ones won’t come up in your votes.`
          : `Tap the ones you’ve ${word}. You’ll vote on those first, and the others won’t come up (you can bring them back on the Account page).`}
        {first && reward ? ` Finish it for +${reward} coins.` : ''}
      </p>

      <div className="setup__tools">
        <button type="button" className="ghost" onClick={() => setPicked(new Set(setup.items.map((i) => i.id)))}>
          Select all
        </button>
        <button type="button" className="ghost" onClick={() => setPicked(new Set())}>
          Clear
        </button>
        <span className="setup__count">{picked.size} selected</span>
      </div>

      <ul className="setup__grid">
        {setup.items.map((item) => {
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
        {first && picked.size < FEW && (
          <small className="form-note">
            With fewer than {FEW} there won’t be many duels: new ones show up as items get added.
          </small>
        )}
        {error && <small className="form-note form-note--error">{error}</small>}
        <div className="setup__actions">
          <button type="button" className="ghost" disabled={busy} onClick={() => void finish(true)}>
            {review ? 'Cancel' : 'Skip'}
          </button>
          <button type="button" className="button" disabled={busy} onClick={() => void finish()}>
            {first ? `Start voting (${picked.size})` : review ? `Save (${picked.size})` : `Done (${picked.size})`}
          </button>
        </div>
      </div>
    </section>
  );
}
