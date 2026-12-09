import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../lib/api';

/** /join/:code — invite link to a group. */
export function JoinPage() {
  const { code = '' } = useParams();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const join = async () => {
    setBusy(true);
    setError(null);
    try {
      const g = await api.joinGroup(code);
      navigate(`/ranking/films?board=group:${g.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <section className="account">
      <h1>Join a group</h1>
      <div className="panel">
        <p>
          You were invited to a group (code <code>{code.toUpperCase()}</code>). Its ranking is built from its members’
          votes, and your votes so far count in it too.
        </p>
        <button type="button" className="button join-button" disabled={busy} onClick={() => void join()}>
          Join the group
        </button>
        {error && (
          <p className="form-note form-note--error">
            {error} <Link to="/account">Go to your account →</Link>
          </p>
        )}
      </div>
    </section>
  );
}
