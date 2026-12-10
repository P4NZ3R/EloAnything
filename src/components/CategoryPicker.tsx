import { useState } from 'react';
import { CATEGORIES, VOTABLE_CATEGORIES, hiddenByUser, setHiddenByUser } from '../lib/categories';

interface Props {
  /** first visit: full-page intro; otherwise a panel on the Account page */
  intro?: boolean;
  onSaved?: () => void;
}

/** Which categories to show in the tabs. Stored in this browser (no account needed). */
export function CategoryPicker({ intro = false, onSaved }: Props) {
  const [hidden, setHidden] = useState<Set<string>>(new Set(hiddenByUser() ?? []));
  const [saved, setSaved] = useState(false);
  const parents = CATEGORIES.filter((c) => !c.parent);
  const childrenOf = (slug: string) => VOTABLE_CATEGORIES.filter((c) => c.parent === slug);
  const none = VOTABLE_CATEGORIES.every((c) => hidden.has(c.slug));

  const toggle = (slug: string) => {
    setSaved(false);
    setHidden((h) => {
      const n = new Set(h);
      if (n.has(slug)) n.delete(slug);
      else n.add(slug);
      return n;
    });
  };

  const save = () => {
    setHiddenByUser([...hidden]);
    setSaved(true);
    onSaved?.();
  };

  const box = (slug: string, name: string) => (
    <label key={slug} className="pick">
      <input type="checkbox" checked={!hidden.has(slug)} onChange={() => toggle(slug)} />
      {name}
    </label>
  );

  return (
    <div className={intro ? 'picker picker--intro' : 'panel picker'}>
      {intro ? (
        <>
          <h1>What do you want to rank?</h1>
          <p className="form-note">Pick what you’re into. You can change it any time on the Account page.</p>
        </>
      ) : (
        <p>
          <strong>Categories you rank</strong>
        </p>
      )}
      {parents.map((p) => {
        const kids = childrenOf(p.slug);
        if (kids.length === 0) return p.container ? null : box(p.slug, p.name);
        return (
          <fieldset key={p.slug} className="picker__group">
            <legend>{p.name}</legend>
            {kids.map((c) => box(c.slug, c.name))}
          </fieldset>
        );
      })}
      <div className="panel__row">
        <small className="form-note">{none ? 'Pick at least one.' : saved ? 'Saved.' : ''}</small>
        <button type="button" className="button" disabled={none} onClick={save}>
          {intro ? 'Start' : 'Save'}
        </button>
      </div>
    </div>
  );
}
