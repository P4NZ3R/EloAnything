import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from "react-router-dom";
import { CategoryPicker } from '../components/CategoryPicker';
import { CoinsPanel } from '../components/CoinBadge';
import { GroupsPanel } from '../components/GroupsPanel';
import { Poster } from '../components/Poster';
import { api } from '../lib/api';
import { VOTABLE_CATEGORIES } from '../lib/categories';
import { onMerge } from '../lib/events';
import type { Account, ItemInfo } from '../lib/types';

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Email, then the code from the email (its link works too). */
function EmailForm(props: {
  label: string;
  button: string;
  kind: 'save' | 'login';
  onSubmit: (email: string) => Promise<void>;
  onVerified: () => void;
}) {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await props.onSubmit(email.trim());
      setStep('code');
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(false);
  };

  const verify = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.verifyEmailCode(email.trim(), code, props.kind);
      props.onVerified();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  if (step === 'code') {
    return (
      <form className="email-form" onSubmit={verify}>
        <label>
          Code sent to {email.trim()}
          <input
            inputMode="numeric"
            autoComplete="one-time-code"
            required
            pattern="[0-9 ]{6,10}"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="123456"
            autoFocus
          />
        </label>
        <button className="button" type="submit" disabled={busy}>
          Confirm
        </button>
        <p className="form-note">
          Type the code from the email.{' '}
          <button className="link-button" type="button" onClick={() => setStep('email')}>
            Use another email
          </button>
        </p>
        {error && <p className="form-note form-note--error">{error}</p>}
      </form>
    );
  }

  return (
    <form className="email-form" onSubmit={send}>
      <label>
        {props.label}
        <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
      </label>
      <button className="button" type="submit" disabled={busy}>
        {props.button}
      </button>
      {error && <p className="form-note form-note--error">{error}</p>}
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
  const [linkError] = useState(() => api.takeLinkError());

  const load = useCallback(() => {
    api.getAccount().then(setAccount, (e: unknown) => setError(String(e)));
    Promise.all(VOTABLE_CATEGORIES.map((c) => api.listUnseen(c.slug))).then(
      (lists) => setUnseen(Object.fromEntries(VOTABLE_CATEGORIES.map((c, i) => [c.slug, lists[i]]))),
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
      {linkError && account?.isGuest && <p className="notice notice--error">{linkError}</p>}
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
                  <EmailForm
                    label="Keep your progress: add your email"
                    button="Save account"
                    kind="save"
                    onSubmit={api.saveAccountWithEmail}
                    onVerified={load}
                  />
                  <EmailForm
                    label="Already have an account? Log in"
                    button="Send login code"
                    kind="login"
                    onSubmit={api.logInWithEmail}
                    onVerified={load}
                  />
                  <p className="form-note">Logging in adds this guest’s votes to that account.</p>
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

      {account && <CoinsPanel />}

      <CategoryPicker />

      {account && <GroupsPanel account={account} />}

      {account && (
        <div className="panel panel__row">
          <p>
            <strong>Missing a film, series or game?</strong>
            <br />
            <small className="form-note">{account.isGuest ? "Search Wikipedia and add it to the list (needs an email account)." : "Search Wikipedia and add it to the list."}</small>
          </p>
          <Link className="button" to="/suggest">
            + Suggest
          </Link>
        </div>
      )}

      {unseen &&
        VOTABLE_CATEGORIES.map((c) => {
          const list = unseen[c.slug] ?? [];
          return (
            <div key={c.slug}>
              <div className="account__cat">
                <h2>
                  {c.name} you haven’t {c.seenWord}
                </h2>
                <Link to={`/vote/${c.slug}?review`}>Review what you’ve {c.seenWord} →</Link>
              </div>
              {list.length === 0 && (
                <p className="notice">Nothing here. Use “Not {c.seenWord}” while voting to hide one.</p>
              )}
              {list.length > 0 && (
                <ul className="ranking__list">
                  {list.map((item) => (
                    <li key={item.id} className="row row--unseen">
                      <Poster className="row__thumb" size="small" title={item.title} imageUrl={item.image_url} />
                      <span className="row__title">
                        {item.title}
                        {item.subtitle && <small>{item.subtitle}</small>}
                      </span>
                      <button className="ghost" type="button" onClick={() => void restore(item.id)}>
                        I’ve {c.seenWord} it now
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
