// TVmaze posters for TV series. Wikipedia shows a title card / logo for most series; TVmaze has real posters.
// TVmaze API data is CC BY-SA 4.0 (credited in the footer) and its terms allow hotlinking images.
// Rate limit: at least 20 calls per 10 s per IP, so calls are spaced 600 ms apart.
// Same rule as request_item() in SQL: Wikidata P8600 (TVmaze id) first; scripts also try the IMDb id (P345).
import { sleep } from './wiki.mjs';

const UA = process.env.WIKI_USER_AGENT || 'EloAnything/0.1 (series poster import script)';
const GAP_MS = 600;
let last = 0;

async function tvmaze(path) {
  const wait = last + GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  last = Date.now();
  const res = await fetch(`https://api.tvmaze.com${path}`, { headers: { 'user-agent': UA } });
  if (res.status === 404) return null;
  if (res.status === 429) {
    await sleep(5000);
    return tvmaze(path);
  }
  if (!res.ok) throw new Error(`TVmaze ${res.status} ${path}`);
  return res.json();
}

/** TVmaze and IMDb ids of Wikidata items: { Q123: { tvmaze: '1371', imdb: 'tt...' } }. */
export async function seriesIds(qids) {
  const out = {};
  for (let i = 0; i < qids.length; i += 50) {
    const res = await fetch(
      `https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims&ids=${qids.slice(i, i + 50).join('|')}`,
      { headers: { 'user-agent': UA } },
    );
    if (!res.ok) throw new Error(`Wikidata ${res.status}`);
    for (const [qid, e] of Object.entries((await res.json()).entities ?? {})) {
      const claim = (p) => e.claims?.[p]?.[0]?.mainsnak?.datavalue?.value ?? null;
      out[qid] = { tvmaze: claim('P8600'), imdb: claim('P345') };
    }
    await sleep(300);
  }
  return out;
}

/** Full-size TVmaze poster URL for a series, or null. */
export async function tvmazePoster({ tvmaze: id, imdb } = {}) {
  let show = null;
  if (/^\d+$/.test(id ?? '')) show = await tvmaze(`/shows/${id}`);
  if (!show && /^tt\d+$/.test(imdb ?? '')) show = await tvmaze(`/lookup/shows?imdb=${imdb}`);
  return show?.image?.original ?? null;
}
