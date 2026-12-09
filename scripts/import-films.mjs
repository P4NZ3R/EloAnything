// Import the most widespread films from Wikidata, with posters from Wikipedia.
// Usage: npm run import:films -- [--limit 300] [--min-sitelinks 40] [--dry-run]
// Needs in .env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (not needed with --dry-run).
// Films already imported (same Wikidata id) are skipped, so scores are never reset.
import { createClient } from '@supabase/supabase-js';
import { posterForArticle, sleep, topFilms } from './lib/wiki.mjs';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const limit = Number(arg('limit', '300'));
const minSitelinks = Number(arg('min-sitelinks', '40'));
const dryRun = args.includes('--dry-run');

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
if (!dryRun && (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY)) {
  throw new Error('Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY in .env (or use --dry-run)');
}

console.log(`Querying Wikidata for up to ${limit} films...`);
const films = await topFilms({ limit, minSitelinks });
console.log(`${films.length} films found. Fetching posters from Wikipedia...`);

const rows = [];
for (const [i, film] of films.entries()) {
  let image = null;
  try {
    image = await posterForArticle(film.wikiTitle);
  } catch (e) {
    console.log(`  poster error for ${film.title}: ${e.message}`);
  }
  rows.push({ external_id: film.qid, title: film.title, subtitle: film.year, image_url: image });
  if ((i + 1) % 25 === 0) console.log(`  ${i + 1}/${films.length}`);
  await sleep(300); // be polite to Wikimedia (rate limits)
}

const missing = rows.filter((r) => !r.image_url);
console.log(`Posters found: ${rows.length - missing.length}/${rows.length}`);
if (missing.length) console.log(`Without poster: ${missing.map((r) => r.title).join(', ')}`);

if (dryRun) {
  console.table(rows.slice(0, 15));
  process.exit(0);
}

const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const { data: category, error: catErr } = await db.from('categories').select('id').eq('slug', 'films').single();
if (catErr) throw catErr;

const { data, error } = await db
  .from('items')
  .upsert(rows.map((r) => ({ ...r, category_id: category.id })), {
    onConflict: 'category_id,external_id',
    ignoreDuplicates: true,
  })
  .select('id');
if (error) throw error;

console.log(`Done. ${data?.length ?? 0} new films inserted (${rows.length} found).`);
