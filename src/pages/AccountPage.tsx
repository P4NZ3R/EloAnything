import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { GroupsPanel } from '../components/GroupsPanel';
import { Poster } from '../components/Poster';
import { api } from '../lib/api';
import { CATEGORIES } from '../lib/categories';
import { onMerge } from '../lib/events';
import type { Account, ItemInfo } from '../lib/types';

function EmailForm({ label, button, onSubmit }: { label: string; button: string; onSubmit: (email: string) => Promise<void> }) {
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | string>('idle');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setState('sending');
    try {
      await onSubmit(email.trim());
      setState('sent');
    } catch (err) {
      setState(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <form className="email-form" onSubmit={submit}>
      <label>
        {label}
        <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
      </label>
      <button className="button" type="submit" disabled={state === 'sending'}>
        {button}
      </button>
      {state === 'sent' && <p className="form-note">Check your inbox and open the link.</p>}
      {state !== 'idle' && state !== 'sending' && state !== 'sent' && <p className="form-note form-note--error">{state}</p>}
    </form>
  );
}

function NameForm({ current, onSaved }: { current: string | null; onSaved: (name: string) => void }) {
  const [name, setName] = useState(current ?? '');
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | string>('idle');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setState('saving');
    try {
      const saved = await api.setDisplayName(name);
      setName(saved);
      onSaved(saved);
      setState('saved');
    } catch (err) {
      setState(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <form className="email-form" onSubmit={submit}>
      <label>
        Your name (shown to your groups)
        <input
          required
          minLength={2}
          maxLength={24}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setState('idle');
          }}
          placeholder="e.g. Andrea"
        />
      </label>
      <button className="button" type="submit" disabled={state === 'saving' || name.trim() === (current ?? '')}>
        Save
      </button>
      {state === 'saved' && <p className="form-note">Saved.</p>}
      {state !== 'idle' && state !== 'saving' && state !== 'saved' && <p className="form-note form-note--error">{state}</p>}
    </form>
  );
}

export function AccountPage() {
  const [account, setAccount] = useState<Account | null>(null);
  const [unseen, setUnseen] = useState<Record<string, ItemInfo[]> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [merged, setMerged] = useState<number | null>(null);

  const load = useCallback(() => {
    api.getAccount().then(setAccount, (e: unknown) => setError(String(e)));
    Promise.all(CATEGORIES.map((c) => api.listUnseen(c.slug))).then(
      (lists) => setUnseen(Object.fromEntries(CATEGORIES.map((c, i) => [c.slug, lists[i]]))),
      (e: unknown) => setError(String(e)),
    );
  }, []);

  useEffect(load, [load]);
  // a guest session was merged into this account after the magic-link login
  useEffect(
    () =>
      onMerge((votes) => {
        setMerged(votes);
        load();
      }),
    [load],
  );

  const restore = async (id: string) => {
    await api.restoreUnseen(id);
    setUnseen((all) =>
      all ? Object.fromEntries(Object.entries(all).map(([k, list]) => [k, list.filter((i) => i.id !== id)])) : null,
    );
  };

  const logOut = async () => {
    await api.logOut();
    load();
  };

  return (
    <section className="account">
      <h1>Your account</h1>
      {error && <p className="notice notice--error">{error}</p>}
      {merged !== null && merged > 0 && (
        <p className="notice">
          Welcome back! {merged} vote{merged === 1 ? '' : 's'} from your guest session were added to your account.
        </p>
      )}

      {account && (
        <div className="panel">
          {account.isGuest ? (
            <>
              <p>
                You are playing as a <strong>guest</strong>. Your votes and “not seen” list are tied to this browser.
              </p>
              {api.mode === 'mock' ? (
                <p className="form-note">Accounts are available once Supabase is configured.</p>
              ) : (
                <>
                  <EmailForm label="Keep your progress: add your email" button="Save account" onSubmit={api.saveAccountWithEmail} />
                  <EmailForm label="Already have an account? Log in" button="Send login link" onSubmit={api.logInWithEmail} />
                  <p className="form-note">Open the link in this browser and your guest votes are added to that account.</p>
                </>
              )}
            </>
          ) : (
            <div className="panel__row">
              <p>
                Signed in as <strong>{account.email}</strong>
              </p>
              <button className="ghost" type="button" onClick={() => void logOut()}>
                Log out
              </button>
            </div>
          )}
        </div>
      )}

      {account && (
        <div className="panel">
          <NameForm current={account.displayName} onSaved={(n) => setAccount({ ...account, displayName: n })} />
        </div>
      )}

      {account && <GroupsPanel account={account} />}

      {unseen &&
        CATEGORIES.map((c) => {
          const list = unseen[c.slug] ?? [];
          return (
            <div key={c.slug}>
              <h2>{c.name} you haven’t seen</h2>
              {list.length === 0 && <p className="notice">Nothing here. Use “Not seen” while voting to hide one.</p>}
              {list.length > 0 && (
                <ul className="ranking__list">
                  {list.map((item) => (
                    <li key={item.id} className="row row--unseen">
                      <Poster className="row__thumb" title={item.title} imageUrl={item.image_url} />
                      <span className="row__title">
                        {item.title}
                        {item.subtitle && <small>{item.subtitle}</small>}
                      </span>
                      <button className="ghost" type="button" onClick={() => void restore(item.id)}>
                        I’ve seen it now
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
    </section>
  );
}
