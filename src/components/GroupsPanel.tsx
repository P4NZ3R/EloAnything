import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import type { Account, Group } from '../lib/types';

export const inviteLink = (code: string) => `${window.location.origin}/join/${code}`;

function GroupCard({ group, onLeft }: { group: Group; onLeft: () => void }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(inviteLink(group.invite_code));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError(`Copy this link: ${inviteLink(group.invite_code)}`);
    }
  };

  const leave = async () => {
    if (!window.confirm(`Leave “${group.name}”? Your votes stop counting in its ranking.`)) return;
    try {
      await api.leaveGroup(group.id);
      onLeft();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <li className="group-card">
      <div className="group-card__head">
        <strong>{group.name}</strong>
        <Link to={`/ranking/films?board=group:${group.id}`}>Ranking →</Link>
      </div>
      <p className="group-card__members">
        {group.members.map((m, i) => (
          <span key={i} className={m.is_me ? 'me' : undefined}>
            {m.is_me ? m.name : (
              <Link to={`/friend/${m.user_id}`} title={`See ${m.name}’s ranking`}>
                {m.name}
              </Link>
            )}
            {m.role === 'owner' && ' ★'}
          </span>
        ))}
      </p>
      <div className="group-card__actions">
        <button type="button" className="ghost" onClick={() => void copy()}>
          {copied ? 'Link copied!' : 'Copy invite link'}
        </button>
        <code>{group.invite_code}</code>
        <button type="button" className="ghost" onClick={() => void leave()}>
          Leave
        </button>
      </div>
      {error && <p className="form-note form-note--error">{error}</p>}
    </li>
  );
}

/** Groups section of the Account page. */
export function GroupsPanel({ account }: { account: Account }) {
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api.listGroups().then(setGroups, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  useEffect(load, [load]);

  const run = (fn: () => Promise<unknown>) => async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await fn();
      setName('');
      setCode('');
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const blocked = api.mode === 'mock'
    ? 'Groups are available once Supabase is configured.'
    : account.isGuest
      ? 'Groups need an account: add your email above first.'
      : !account.displayName
        ? 'Choose your name above first: it is what your group sees.'
        : null;

  return (
    <div className="panel">
      <h2>Groups</h2>
      <p className="form-note">
        A group has its own ranking built from its members’ votes (including votes cast before joining). Your votes
        always count in the global ranking too.
      </p>

      {groups && groups.length > 0 && (
        <ul className="group-list">
          {groups.map((g) => (
            <GroupCard key={g.id} group={g} onLeft={load} />
          ))}
        </ul>
      )}

      {blocked ? (
        <p className="form-note">{blocked}</p>
      ) : (
        <>
          <form className="email-form" onSubmit={run(() => api.createGroup(name))}>
            <label>
              New group
              <input required minLength={2} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Friday movie club" />
            </label>
            <button className="button" type="submit" disabled={busy}>
              Create
            </button>
          </form>
          <form className="email-form" onSubmit={run(() => api.joinGroup(code))}>
            <label>
              Join with a code
              <input required minLength={8} maxLength={8} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="ABCD2345" />
            </label>
            <button className="button" type="submit" disabled={busy}>
              Join
            </button>
          </form>
        </>
      )}
      {error && <p className="form-note form-note--error">{error}</p>}
    </div>
  );
}
