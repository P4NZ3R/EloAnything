import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Poster } from '../components/Poster';
import { api } from '../lib/api';
import type { ItemRequestResult } from '../lib/types';
import { searchWikipedia, type WikiResult } from '../lib/wikiSearch';

const DEBOUNCE_MS = 450;

/** /suggest — search Wikipedia and ask for a film, series or game to be added. */
const KIND_LABEL = { film: 'Film', series: 'TV series', videogame: 'Video game', boardgame: 'Board game' } as const;

export function SuggestPage() {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<WikiResult[] | null>(null);
  const [known, setKnown] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<Record<string, ItemRequestResult | 'sending' | string>>({});

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults(null);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const found = await searchWikipedia(q, ctrl.signal);
        const existing = await api.existingItems(found.map((r) => r.qid));
        if (ctrl.signal.aborted) return;
        setKnown(new Set(existing));
        setResults(found);
        setError(null);
      } catch (e) {
        if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      }
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [query]);

  const request = async (r: WikiResult) => {
    setSent((s) => ({ ...s, [r.qid]: 'sending' }));
    try {
      const res = await api.requestItem(r.qid);
      setSent((s) => ({ ...s, [r.qid]: res }));
      if (res.status !== 'rejected') setKnown((k) => new Set(k).add(r.qid));
    } catch (e) {
      setSent((s) => ({ ...s, [r.qid]: e instanceof Error ? e.message : String(e) }));
    }
  };

  const status = (r: WikiResult) => {
    const s = sent[r.qid];
    if (s === 'sending') return <span className="form-note">Checking…</span>;
    if (typeof s === 'string') return <span className="form-note form-note--error">{s}</span>;
    if (s?.status === 'added') {
      return (
        <span className="form-note">
          Added! <Link to={`/vote/${s.category}`}>Vote on it →</Link>
        </span>
      );
    }
    if (s?.status === 'rejected') return <span className="form-note form-note--error">{s.reason}</span>;
    if (s?.status === 'duplicate' || known.has(r.qid)) return <span className="form-note">Already in the list</span>;
    return (
      <button type="button" className="ghost" onClick={() => void request(r)}>
        Add it
      </button>
    );
  };

  return (
    <section className="account">
      <h1>Suggest something</h1>
      <p className="form-note">
        Anything with an English Wikipedia article as a film, TV series, video game or board game can be added. It joins the vote right away
        and gets matched first until it has a rank. You need an account (email) to suggest, up to 5 a day.
      </p>
      <input
        className="search"
        type="search"
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search a title, e.g. Amélie or Catan"
        aria-label="Search Wikipedia"
      />
      {error && <p className="notice notice--error">{error}</p>}
      {results && results.length === 0 && <p className="notice">No film, series or game found on Wikipedia.</p>}
      {results && results.length > 0 && (
        <ul className="ranking__list">
          {results.map((r) => (
            <li key={r.qid} className="row row--unseen">
              <Poster className="row__thumb" size="small" title={r.title} imageUrl={r.thumb} />
              <span className="row__title">
                {r.title}
                <small>
                  {KIND_LABEL[r.kind]}
                  {r.description ? ` · ${r.description}` : ''}
                </small>
              </span>
              {status(r)}
            </li>
          ))}
        </ul>
      )}
      <p className="ranking__total">
        Search by <a href="https://en.wikipedia.org" target="_blank" rel="noreferrer">Wikipedia</a>
      </p>
    </section>
  );
}
