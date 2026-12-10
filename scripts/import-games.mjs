// Starting list of video games and board games, with covers from Wikipedia.
//   Video games: Steam's 100 most played right now (public chart API, no key), matched to Wikidata through the
//   Steam app id (P1733), then topped up with the most widespread video games on Wikipedia (number of language
//   editions), so console games are in too. Board games: the most widespread board games on Wikipedia published
//   since 1900 (without that, ancient and traditional games like senet or chaturanga fill the list).
// Writes the videogames / boardgames lists of src/data/seed.json (films and series are kept) and
// data/games-report.md (items without a cover). --supabase also inserts new items into the DB
// (needs the game categories migration live). Usage: npm run import:games -- [--video 150] [--board 50] [--supabase]
import { readFile, writeFile } from 'node:fs/promises';
import { infoboxImage, posterForArticle, sleep, sparql } from './lib/wiki.mjs';

const args = process.argv.slice(2);
const arg = (name, def) => Number(args[args.indexOf(`--${name}`) + 1] || def) || def;
const VIDEO = args.includes('--video') ? arg('video', 150) : 150;
const BOARD = args.includes('--board') ? arg('board', 50) : 50;
const toSupabase = args.includes('--supabase');
const UA = process.env.WIKI_USER_AGENT || 'EloAnything/0.1 (game import script)';

const row = (b) => ({
  qid: b.game.value.split('/').pop(),
  title: b.label.value.charAt(0).toUpperCase() + b.label.value.slice(1),
  year: b.year?.value ?? null,
  wikiTitle: decodeURIComponent(b.article.value.split('/wiki/').pop()).replaceAll('_', ' '),
});

const SELECT = `
  ?article schema:about ?game; schema:isPartOf <https://en.wikipedia.org/>.
  ?game rdfs:label ?label. FILTER(LANG(?label) = "en")
  OPTIONAL { ?game wdt:P577 ?date }`;

async function steamGames() {
  const res = await fetch('https://api.steampowered.com/ISteamChartsService/GetMostPlayedGames/v1/', {
    headers: { 'user-agent': UA },
  });
  if (!res.ok) throw new Error(`Steam ${res.status}`);
  const appids = ((await res.json()).response?.ranks ?? []).map((r) => String(r.appid));
  const rows = await sparql(`
    SELECT ?game ?label ?article ?appid (MIN(YEAR(?date)) AS ?year) WHERE {
      VALUES ?appid { ${appids.map((a) => `"${a}"`).join(' ')} }
      ?game wdt:P1733 ?appid; wdt:P31 wd:Q7889.
      ${SELECT}
    } GROUP BY ?game ?label ?article ?appid`);
  const byApp = new Map(rows.map((b) => [b.appid.value, row(b)]));
  return appids.map((a) => byApp.get(a)).filter(Boolean); // Steam order
}

async function widespread(classQid, limit, minLinks, minYear = null) {
  const rows = await sparql(`
    SELECT ?game ?label ?article ?links (MIN(YEAR(?date)) AS ?year) WHERE {
      ?game wdt:P31 wd:${classQid}; wikibase:sitelinks ?links.
      FILTER(?links >= ${minLinks})
      ${SELECT}
    } GROUP BY ?game ?label ?article ?links
    ${minYear ? `HAVING (MIN(YEAR(?date)) >= ${minYear})` : ''}
    ORDER BY DESC(?links) LIMIT ${limit}`);
  return rows.map(row);
}

const RERELEASE = /\s+(?:Enhanced|Remastered|Remake|Definitive Edition|Legacy Edition)$/i;

function merge(lists, n) {
  const seen = new Set();
  const out = [];
  for (const list of lists) for (const g of list) if (out.length < n && !seen.has(g.qid)) (seen.add(g.qid), out.push(g));
  // a re-release of a game already in the list is dropped
  const titles = new Set(out.map((g) => g.title.toLowerCase()));
  return out.filter((g) => !RERELEASE.test(g.title) || !titles.has(g.title.replace(RERELEASE, '').toLowerCase()));
}

console.log('Steam most played...');
const steam = await steamGames();
console.log(`  ${steam.length} matched on Wikidata`);
const videoTop = await widespread('Q7889', VIDEO * 2, 20);
const boardTop = await widespread('Q131436', BOARD * 2, 5, 1900);
// one spare so a dropped re-release still leaves VIDEO games
const lists = { videogames: merge([steam, videoTop], VIDEO + 1).slice(0, VIDEO), boardgames: merge([boardTop], BOARD) };

const seed = JSON.parse(await readFile('src/data/seed.json', 'utf8'));
const report = [];
for (const [slug, games] of Object.entries(lists)) {
  const old = new Map((seed[slug] ?? []).map((i) => [i.external_id, i]));
  const items = [];
  for (const [n, g] of games.entries()) {
    process.stdout.write(`\r${slug} ${n + 1}/${games.length}`);
    let image = old.get(g.qid)?.image_url ?? null;
    if (!image) {
      image = await posterForArticle(g.wikiTitle).catch(() => null);
      if (!image) image = await infoboxImage(g.wikiTitle).catch(() => null);
      await sleep(150);
    }
    if (!image) report.push(`| ${slug} | ${g.title} | [${g.qid}](https://www.wikidata.org/wiki/${g.qid}) |`);
    items.push({ external_id: g.qid, title: g.title, subtitle: g.year, image_url: image });
  }
  console.log();
  seed[slug] = items;
}

await writeFile('src/data/seed.json', JSON.stringify(seed, null, 2) + '\n');
await writeFile('data/games-report.md', [
  '# Games without a cover', '', `${report.length} of ${VIDEO + BOARD}`, '',
  '| Category | Title | Wikidata |', '| --- | --- | --- |', ...report, '',
].join('\n'));
console.log(`${lists.videogames.length} video games, ${lists.boardgames.length} board games -> src/data/seed.json`);
console.log(`${report.length} without a cover -> data/games-report.md`);

if (toSupabase) {
  const { createClient } = await import('@supabase/supabase-js');
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) throw new Error('Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
  const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  for (const slug of Object.keys(lists)) {
    const { data: cat, error } = await db.from('categories').select('id').eq('slug', slug).single();
    if (error) throw new Error(`${slug}: ${error.message} (is the game categories migration live?)`);
    const { data, error: upErr } = await db
      .from('items')
      .upsert(seed[slug].map((i) => ({ ...i, category_id: cat.id })), { onConflict: 'category_id,external_id', ignoreDuplicates: true })
      .select('id');
    if (upErr) throw upErr;
    console.log(`Supabase ${slug}: ${data?.length ?? 0} new`);
  }
}
