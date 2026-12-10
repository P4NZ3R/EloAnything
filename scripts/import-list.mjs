// Match a list of titles (CSV: Title,Type,Year - Type = Film | Series | empty, Year optional) against Wikidata,
// fetch posters (Wikipedia; TVmaze for series), report anything that needs a human check, and write the result:
//   - src/data/seed.json   (used by demo mode)
//   - data/match-report.md (what did not match / looks wrong)
//   - with --supabase: also insert into Supabase (needs SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY)
// Usage: npm run import:list -- [data/titles.csv] [--supabase]
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { matchTitle, sleep } from './lib/wiki.mjs';
import { seriesIds, tvmazePoster } from './lib/tvmaze.mjs';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--')) ?? 'data/titles.csv';
const toSupabase = args.includes('--supabase');

function parseCsv(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"' && line[i + 1] === '"' && quoted) { cur += '"'; i++; }
      else if (ch === '"') quoted = !quoted;
      else if (ch === ',' && !quoted) { cells.push(cur); cur = ''; }
      else cur += ch;
    }
    cells.push(cur);
    rows.push(cells.map((c) => c.trim()));
  }
  return rows;
}

const [header, ...rows] = parseCsv(await readFile(file, 'utf8'));
const titleCol = header.findIndex((h) => /title|name|titolo/i.test(h));
const typeCol = header.findIndex((h) => /type|tipo/i.test(h));
const yearCol = header.findIndex((h) => /year|anno/i.test(h));
if (titleCol < 0) throw new Error(`No title column in ${file}`);

const toType = (t) => (/series|serie|tv|show/i.test(t ?? '') ? 'series' : /film|movie/i.test(t ?? '') ? 'film' : null);

const seed = { films: [], series: [] };
const report = [];
const seen = new Set();

for (const [n, row] of rows.entries()) {
  const title = row[titleCol];
  if (!title) continue;
  const type = toType(row[typeCol]);
  process.stdout.write(`[${n + 1}/${rows.length}] ${title} ... `);

  let result;
  try {
    result = await matchTitle(title, type, row[yearCol] || null);
  } catch (e) {
    result = { best: null, issues: [`lookup failed: ${e.message.slice(0, 120)}`] };
  }
  const { best, issues } = result;
  let poster = best?.poster ?? null;
  if (best?.type === 'series') {
    // Wikipedia mostly has title cards / logos for series: prefer the TVmaze poster
    const ids = await seriesIds([best.qid]).catch(() => ({}));
    poster = (await tvmazePoster(ids[best.qid]).catch(() => null)) ?? poster;
  }
  if (best && seen.has(best.qid)) issues.push(`duplicate of another row ("${best.label}")`);

  console.log(best ? `${best.label} (${best.year}) ${best.qid}${issues.length ? '  ⚠' : ''}` : 'NOT FOUND');
  report.push({ row: n + 2, title, type: row[typeCol] || '', best, issues });

  if (best && !seen.has(best.qid)) {
    seen.add(best.qid);
    (best.type === 'series' ? seed.series : seed.films).push({
      external_id: best.qid,
      title: best.label,
      subtitle: best.year,
      image_url: poster,
    });
  }
  await sleep(200);
}

// ---- outputs ----
await mkdir('src/data', { recursive: true });
await writeFile('src/data/seed.json', JSON.stringify(seed, null, 2) + '\n');

const flagged = report.filter((r) => r.issues.length);
const md = [
  `# Match report for ${file}`,
  '',
  `${report.length} rows · ${seed.films.length} films + ${seed.series.length} series imported · ${flagged.length} to check`,
  '',
  '| Row | Sheet title | Sheet type | Matched as | Issues |',
  '| --- | --- | --- | --- | --- |',
  ...flagged.map(
    (r) =>
      `| ${r.row} | ${r.title} | ${r.type || '—'} | ${r.best ? `${r.best.label} (${r.best.year}, ${r.best.type}, [${r.best.qid}](https://www.wikidata.org/wiki/${r.best.qid}))` : '—'} | ${r.issues.join('; ')} |`,
  ),
  '',
].join('\n');
await writeFile('data/match-report.md', md);

console.log(`\n${seed.films.length} films, ${seed.series.length} series -> src/data/seed.json`);
console.log(`${flagged.length} rows to check -> data/match-report.md`);

if (toSupabase) {
  const { createClient } = await import('@supabase/supabase-js');
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) throw new Error('Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
  const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  for (const [slug, items] of Object.entries(seed)) {
    const { data: cat, error } = await db.from('categories').select('id').eq('slug', slug).single();
    if (error) throw error;
    const { data, error: upErr } = await db
      .from('items')
      .upsert(items.map((i) => ({ ...i, category_id: cat.id })), { onConflict: 'category_id,external_id', ignoreDuplicates: true })
      .select('id');
    if (upErr) throw upErr;
    console.log(`Supabase ${slug}: ${data?.length ?? 0} new`);
  }
}
