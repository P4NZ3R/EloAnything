// Browser-side search of English Wikipedia for the "Suggest an item" page. Runs in the visitor's browser
// (no Supabase load); the server re-checks the chosen item in public.request_item().

/**
 * Kind of work from a Wikipedia short description. Keep in sync with kindFromDescription() in
 * scripts/lib/wiki.mjs and public.wiki_kind() in Server/supabase/migrations.
 */
export function kindFromDescription(desc = ''): 'film' | 'series' | 'franchise' | null {
  // people, companies, festivals...: "film producer", "anime director", "film studio", "(born 1948)"
  if (/\b(?:films?|movies?|television|tv|anime|animation|animated|cartoons?|series|sitcom)\s+(?:producers?|directors?|actors?|actress(?:es)?|writers?|screenwriters?|composers?|animators?|cinematographers?|editors?|critics?|journalists?|presenters?|hosts?|personality|personalities|executives?|stars?|makers?|historians?|scholars?|studios?|company|companies|distributors?|networks?|channels?|stations?|festivals?|awards?|schools?|magazines?|conventions?|genres?|industry|score|format)\b|\bborn\b/i.test(desc)) return null;
  if (/television film|\btv film|anime film|animated film/i.test(desc)) return 'film';
  if (/film series|franchise|trilogy|series of films/i.test(desc)) return 'franchise';
  if (/television|\btv\b|miniseries|sitcom|anime|web series|streaming/i.test(desc)) return 'series';
  if (/soundtrack|album|\bsong\b|manga|comic|novel|\bbook\b|video game|character|episode|season/i.test(desc)) return null;
  if (/\bseries\b/i.test(desc)) return 'series';
  if (/\bfilm\b|\bmovie\b/i.test(desc)) return 'film';
  return null;
}

export interface WikiResult {
  qid: string;
  title: string;
  description: string;
  kind: 'film' | 'series';
  year: string | null;
  thumb: string | null;
}

interface Page {
  title: string;
  index: number;
  description?: string;
  pageprops?: { wikibase_item?: string };
  thumbnail?: { source: string };
}

/** Films and TV series matching a title (one Wikipedia API call). */
export async function searchWikipedia(query: string, signal?: AbortSignal): Promise<WikiResult[]> {
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    origin: '*',
    generator: 'search',
    gsrsearch: query,
    gsrlimit: '15',
    prop: 'pageprops|description|pageimages',
    ppprop: 'wikibase_item',
    piprop: 'thumbnail',
    pithumbsize: '160',
    pilicense: 'any',
  });
  const res = await fetch(`https://en.wikipedia.org/w/api.php?${params}`, { signal });
  if (!res.ok) throw new Error('Wikipedia search is not available right now');
  const data = (await res.json()) as { query?: { pages?: Page[] } };
  return (data.query?.pages ?? [])
    .sort((a, b) => a.index - b.index)
    .flatMap((p) => {
      const kind = kindFromDescription(p.description);
      const qid = p.pageprops?.wikibase_item;
      if (!qid || (kind !== 'film' && kind !== 'series')) return [];
      return [{
        qid,
        title: p.title.replace(/\s*\([^)]*\)\s*$/, ''),
        description: p.description ?? '',
        kind,
        year: p.description?.match(/\b(18|19|20)\d{2}\b/)?.[0] ?? null,
        thumb: p.thumbnail?.source ?? null,
      }];
    });
}
