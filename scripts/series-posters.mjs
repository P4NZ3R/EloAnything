// Switch TV series to TVmaze posters (Wikipedia mostly has title cards / logos for series).
// Updates src/data/seed.json and, when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set, the items in Supabase.
// Items TVmaze does not know keep their current image. Only image_url changes: scores and votes are untouched.
// Usage: npm run posters:series [-- --dry-run]
import { readFile, writeFile } from 'node:fs/promises';
import { seriesIds, tvmazePoster } from './lib/tvmaze.mjs';

const dryRun = process.argv.includes('--dry-run');
const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;

const seed = JSON.parse(await readFile('src/data/seed.json', 'utf8'));
let db = null;
let live = [];
if (SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY) {
  const { createClient } = await import('@supabase/supabase-js');
  db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const { data, error } = await db
    .from('items')
    .select('id, title, external_id, image_url, categories!items_category_id_fkey!inner(slug)')
    .eq('categories.slug', 'series');
  if (error) throw error;
  live = data;
} else {
  console.log('No Supabase keys: updating seed.json only.');
}

const qids = [...new Set([...seed.series, ...live].map((i) => i.external_id).filter((q) => /^Q\d+$/.test(q ?? '')))];
const ids = await seriesIds(qids);

const posters = {};
for (const [n, qid] of qids.entries()) {
  posters[qid] = await tvmazePoster(ids[qid]).catch((e) => (console.log(`  ${qid}: ${e.message}`), null));
  process.stdout.write(`\r${n + 1}/${qids.length}`);
}
console.log();

let seedChanged = 0;
for (const item of seed.series) {
  const p = posters[item.external_id];
  if (p && p !== item.image_url) {
    item.image_url = p;
    seedChanged++;
  }
}
const missing = qids.filter((q) => !posters[q]);
console.log(`TVmaze posters: ${qids.length - missing.length}/${qids.length}. Kept the old image for: ${missing.join(', ') || 'none'}`);

if (dryRun) {
  console.log(`Dry run: would change ${seedChanged} seed items and ${live.filter((i) => posters[i.external_id] && posters[i.external_id] !== i.image_url).length} live items.`);
  process.exit(0);
}
await writeFile('src/data/seed.json', JSON.stringify(seed, null, 2) + '\n');
console.log(`seed.json: ${seedChanged} posters changed`);

if (db) {
  let ok = 0;
  for (const item of live) {
    const p = posters[item.external_id];
    if (!p || p === item.image_url) continue;
    const { error } = await db.from('items').update({ image_url: p }).eq('id', item.id);
    if (error) console.log(`skip ${item.title}: ${error.message}`);
    else ok++;
  }
  console.log(`Supabase: ${ok} posters changed`);
}
