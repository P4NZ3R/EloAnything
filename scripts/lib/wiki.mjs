// Wikidata (film list) + Wikipedia (posters). Public APIs, no account or key needed.
// Wikimedia asks automated clients to send a descriptive User-Agent: set WIKI_USER_AGENT in .env
// (e.g. "EloAnything/0.1 (https://your-site.netlify.app; you@example.com)").

const UA = process.env.WIKI_USER_AGENT || 'EloAnything/0.1 (film poster import script)';
const POSTER_WIDTH = 500;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, init = {}) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { ...init, headers: { 'user-agent': UA, accept: 'application/json', ...init.headers } });
    if (res.status === 404) return null;
    if (res.ok) return res.json();
    if ((res.status === 429 || res.status >= 500) && attempt < 7) {
      // honour Retry-After when given, else exponential backoff: 2s, 4s, 8s, ...
      const retryAfter = Number(res.headers.get('retry-after'));
      await sleep(retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** attempt);
      continue;
    }
    throw new Error(`${res.status} ${url}: ${(await res.text()).slice(0, 200)}`);
  }
}

/** Run a Wikidata SPARQL query; returns the result bindings. */
export async function sparql(query) {
  const url = `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`;
  const data = await getJson(url, { headers: { accept: 'application/sparql-results+json' } });
  return data?.results?.bindings ?? [];
}

/** Most widespread films on Wikidata (popularity ~ number of Wikipedia editions). */
export async function topFilms({ limit = 300, minSitelinks = 40 } = {}) {
  const query = `
    SELECT ?film ?label ?article ?links (MIN(YEAR(?date)) AS ?year) WHERE {
      ?film wdt:P31 wd:Q11424; wikibase:sitelinks ?links.
      FILTER(?links >= ${Number(minSitelinks)})
      ?article schema:about ?film; schema:isPartOf <https://en.wikipedia.org/>.
      ?film rdfs:label ?label. FILTER(LANG(?label) = "en")
      OPTIONAL { ?film wdt:P577 ?date }
    }
    GROUP BY ?film ?label ?article ?links
    ORDER BY DESC(?links)
    LIMIT ${Number(limit)}`;
  const url = `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`;
  const data = await getJson(url, { headers: { accept: 'application/sparql-results+json' } });
  return data.results.bindings.map((b) => ({
    qid: b.film.value.split('/').pop(),
    title: b.label.value,
    year: b.year?.value ?? null,
    wikiTitle: decodeURIComponent(b.article.value.split('/wiki/').pop()),
  }));
}

// ---------------------------------------------------------------------------
// Matching a free-text title (from a list) to a film / TV series.
// 1. Direct guesses at Wikipedia's naming conventions ("X (2008 film)", "X (TV series)", ...)
//    plus a Wikipedia search: page, short description, Wikidata id and lead image in one call.
// 2. One Wikidata call for labels and popularity (number of Wikipedia editions). No SPARQL.
// ---------------------------------------------------------------------------

export function normalizeTitle(s) {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
const norm = normalizeTitle;

/** Kind of work from a Wikipedia short description ("2010 film by ...", "American television series"). */
export function kindFromDescription(desc = '') {
  // people, companies, festivals...: "film producer", "anime director", "film studio", "(born 1948)"
  if (/\b(?:films?|movies?|television|tv|anime|animation|animated|cartoons?|series|sitcom|games?)\s+(?:producers?|directors?|actors?|actress(?:es)?|writers?|screenwriters?|composers?|animators?|cinematographers?|editors?|critics?|journalists?|presenters?|hosts?|personality|personalities|executives?|stars?|makers?|historians?|scholars?|studios?|company|companies|distributors?|networks?|channels?|stations?|festivals?|awards?|schools?|magazines?|conventions?|genres?|industry|score|format|developers?|designers?|publishers?|consoles?|engines?)\b|\bborn\b/i.test(desc)) return null;
  if (/television film|\btv film|anime film|animated film/i.test(desc)) return 'film';
  if (/video game series|video game franchise|game series|series of (?:video )?games/i.test(desc)) return 'franchise';
  if (/\bvideo ?game\b/i.test(desc)) return 'videogame';
  if (/\b(?:board|tabletop|card|dice) game\b/i.test(desc)) return 'boardgame';
  if (/\b(?:action|platform|puzzle|racing|shooter|role-playing|adventure|sandbox|survival|fighting|stealth|rhythm|simulation|strategy|sports|horror) game\b/i.test(desc)) return 'videogame';
  if (/film series|franchise|trilogy|series of films/i.test(desc)) return 'franchise';
  if (/television|\btv\b|miniseries|sitcom|anime|web series|streaming/i.test(desc)) return 'series';
  if (/soundtrack|album|\bsong\b|manga|comic|novel|\bbook\b|character|episode|season/i.test(desc)) return null;
  if (/\bseries\b/i.test(desc)) return 'series';
  if (/\bfilm\b|\bmovie\b/i.test(desc)) return 'film';
  return null;
}

const yearIn = (s = '') => s.match(/\b(18|19|20)\d{2}\b/)?.[0] ?? null;
const stripParen = (t) => t.replace(/\s*\([^)]*\)\s*$/, '');

function levenshtein(a, b) {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return d[b.length];
}

/** Loose "is this plausibly the same title" check (typos, missing "The", subtitles). */
function similar(a, b) {
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  return 1 - levenshtein(a, b) / Math.max(a.length, b.length) >= 0.75;
}

async function wikidataInfo(ids, withClaims = false) {
  if (ids.length === 0) return {};
  const props = withClaims ? 'labels|sitelinks|claims' : 'labels|sitelinks';
  const data = await getJson(
    `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${ids.join('|')}&props=${props}&languages=en&format=json`,
  );
  return data?.entities ?? {};
}

function startYear(entity, kind) {
  for (const p of kind === 'series' ? ['P580', 'P577'] : ['P577', 'P580']) {
    const years = (entity?.claims?.[p] ?? [])
      .map((c) => c.mainsnak?.datavalue?.value?.time?.slice(1, 5))
      .filter(Boolean)
      .sort();
    if (years.length) return years[0];
  }
  return null;
}

/** Image shown in the article's infobox (series use title cards / posters there). */
export async function infoboxImage(wikiTitle) {
  const data = await getJson(
    `https://en.wikipedia.org/w/api.php?action=parse&format=json&formatversion=2&redirects=1&prop=text&section=0&page=${encodeURIComponent(wikiTitle)}`,
  );
  const html = data?.parse?.text ?? '';
  const box = html.indexOf('class="infobox');
  if (box < 0) return null;
  for (const m of html.slice(box).matchAll(/<img[^>]+>/g)) {
    const tag = m[0];
    const src = tag.match(/src="([^"]+)"/)?.[1];
    const width = Number(tag.match(/data-file-width="(\d+)"/)?.[1] ?? tag.match(/width="(\d+)"/)?.[1] ?? 0);
    if (!src || width < 120 || /Flag_of|Symbol_|Icon/i.test(src)) continue;
    const url = src.startsWith('//') ? `https:${src}` : src;
    return width >= POSTER_WIDTH ? url.replace(/\/\d+px-/, `/${POSTER_WIDTH}px-`) : url;
  }
  return null;
}

const PAGE_PROPS = `prop=pageprops|description|pageimages&ppprop=wikibase_item&piprop=thumbnail&pithumbsize=${POSTER_WIDTH}&pilicense=any`;

function toCandidate(p, rank, direct) {
  return {
    wikiTitle: p.title,
    qid: p.pageprops.wikibase_item,
    description: p.description ?? '',
    kind: kindFromDescription(p.description),
    poster: p.thumbnail?.source ?? null,
    rank,
    direct,
    year: yearIn(p.description) ?? yearIn(p.title.match(/\(([^)]*)\)$/)?.[1]),
  };
}

/**
 * Find the best film/series for a title.
 * type: 'film' | 'series' | null (unknown: both accepted). year: optional, used to disambiguate.
 * Returns { best, issues[] }; best = { qid, label, year, type, wikiTitle, poster, description }.
 */
export async function matchTitle(title, type, year = null) {
  const issues = [];
  const kinds = type ? [type] : ['film', 'series'];
  const byQid = new Map();
  const add = (c) => {
    const prev = byQid.get(c.qid);
    if (!prev || (c.direct && !prev.direct) || (c.direct === prev.direct && c.rank < prev.rank)) byQid.set(c.qid, c);
  };

  // 1. direct guesses at standard article names
  const guesses = new Set([title]);
  for (const k of kinds) {
    const label = k === 'film' ? 'film' : 'TV series';
    guesses.add(`${title} (${label})`);
    if (year) guesses.add(`${title} (${year} ${label})`);
    if (k === 'series') ['American', 'British', 'Japanese'].forEach((c) => guesses.add(`${title} (${c} TV series)`));
  }
  const direct = await getJson(
    `https://en.wikipedia.org/w/api.php?action=query&format=json&redirects=1&titles=${encodeURIComponent([...guesses].join('|'))}&${PAGE_PROPS}`,
  );
  for (const p of Object.values(direct?.query?.pages ?? {})) if (p.pageprops?.wikibase_item) add(toCandidate(p, 0, true));

  // 2. search
  for (const k of kinds) {
    const q = [title, year, k === 'film' ? 'film' : 'TV series'].filter(Boolean).join(' ');
    const data = await getJson(
      `https://en.wikipedia.org/w/api.php?action=query&format=json&generator=search&gsrsearch=${encodeURIComponent(q)}&gsrlimit=8&${PAGE_PROPS}`,
    );
    for (const p of Object.values(data?.query?.pages ?? {})) if (p.pageprops?.wikibase_item) add(toCandidate(p, p.index ?? 99, false));
  }

  const wanted = norm(title);
  const all = [...byQid.values()];
  const info = await wikidataInfo(all.map((c) => c.qid).slice(0, 50));
  for (const c of all) {
    const e = info[c.qid];
    c.label = e?.labels?.en?.value ?? stripParen(c.wikiTitle);
    c.links = Object.keys(e?.sitelinks ?? {}).length;
    c.exact = norm(c.label) === wanted || norm(stripParen(c.wikiTitle)) === wanted;
    c.similar = similar(norm(c.label), wanted) || similar(norm(stripParen(c.wikiTitle)), wanted);
  }
  const usable = (c) => !/^list of\b/.test(norm(c.label)) && !/\bseason \d|\bseries \d/.test(norm(c.label)) && c.similar;
  const candidates = all.filter((c) => kinds.includes(c.kind) && usable(c));

  if (candidates.length === 0) {
    const other = all.filter(usable).sort((a, b) => b.links - a.links)[0];
    issues.push(
      other
        ? `not found as ${type ?? 'film/series'}; Wikipedia has "${other.wikiTitle}" (${other.description || 'no description'})`
        : 'not found',
    );
    return { best: null, issues };
  }

  const score = (c) =>
    (c.exact ? 1e6 : 0) + (year && c.year === String(year) ? 5e5 : 0) + (c.direct ? 1e5 : 0) + c.links * 100 - c.rank;
  candidates.sort((a, b) => score(b) - score(a));
  let best = candidates[0];

  // An exact title can be an obscure namesake: prefer a much better-known "<title>: ..." work.
  const famous = candidates.find((c) => norm(c.label).startsWith(wanted + ' ') && c.links >= 3 * best.links);
  if (!year && best.exact && famous) {
    issues.push(`picked the better-known "${famous.label}" over "${best.label}" (${best.year})`);
    best = famous;
  }

  const full = (await wikidataInfo([best.qid], true))[best.qid];
  best.year = startYear(full, best.kind) ?? best.year;

  // A given year must match: otherwise try the next few candidates with their Wikidata start year.
  if (year && best.year !== String(year)) {
    const others = candidates.filter((c) => c !== best).slice(0, 4);
    const infos = await wikidataInfo(others.map((c) => c.qid), true);
    const hit = others.find((c) => startYear(infos[c.qid], c.kind) === String(year));
    if (hit) {
      hit.year = String(year);
      best = hit;
    }
  }
  if (!best.poster) best.poster = await infoboxImage(best.wikiTitle).catch(() => null);

  if (!type) issues.push(`type missing: guessed ${best.kind}`);
  if (!best.exact) issues.push(`title differs: "${title}" -> "${best.label}"`);
  if (year && best.year && best.year !== String(year)) {
    if (best.exact) {
      issues.push(`Wikidata says ${best.year}, kept the list's ${year}`);
      best.year = String(year);
    } else {
      issues.push(`year differs: ${year} -> ${best.year}`);
    }
  }
  const twins = candidates.filter((c) => c !== best && c.exact && c.kind === best.kind);
  if (!year && best.exact && twins.length) {
    issues.push(`ambiguous: picked ${best.year} (most known); also ${twins.map((c) => `"${c.wikiTitle}"`).join(', ')}`);
  }
  if (!best.poster) issues.push('no poster on Wikipedia');

  return {
    best: {
      qid: best.qid,
      label: best.label,
      year: best.year,
      type: best.kind,
      wikiTitle: best.wikiTitle,
      poster: best.poster?.split('?')[0] ?? null,
      description: best.description,
    },
    issues,
  };
}

/** English Wikipedia article title for a Wikidata id. */
export async function wikiTitleForQid(qid) {
  const data = await getJson(
    `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qid}&props=sitelinks&sitefilter=enwiki&format=json`,
  );
  return data?.entities?.[qid]?.sitelinks?.enwiki?.title ?? null;
}

/** Best-guess Wikipedia article for a film title (+ year). */
export async function searchFilmArticle(title, year) {
  const q = `${title} ${year ?? ''} film`.trim();
  const data = await getJson(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=1&format=json`,
  );
  return data?.query?.search?.[0]?.title ?? null;
}

/** Poster (lead image) of a Wikipedia article, ~500px wide, or null. */
export async function posterForArticle(wikiTitle) {
  const path = encodeURIComponent(wikiTitle.replaceAll(' ', '_'));
  const data = await getJson(`https://en.wikipedia.org/api/rest_v1/page/summary/${path}`);
  const original = data?.originalimage;
  const thumb = data?.thumbnail;
  if (!original) return null;
  const clean = (u) => u.split('?')[0];
  if (original.width <= POSTER_WIDTH || !thumb) return clean(original.source);
  // thumbnail URLs look like .../thumb/a/ab/File.jpg/320px-File.jpg
  return clean(thumb.source).replace(/\/\d+px-/, `/${POSTER_WIDTH}px-`);
}
