// Fill in missing posters (items.image_url is null) from Wikipedia.
// Uses the Wikidata id when the item has one, otherwise searches Wikipedia by title + year.
// Usage: npm run posters:backfill
// Needs in .env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
import { createClient } from '@supabase/supabase-js';
import { posterForArticle, searchFilmArticle, sleep, wikiTitleForQid } from './lib/wiki.mjs';

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) throw new Error('Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');

const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

const { data: items, error } = await db
  .from('items')
  .select('id, title, subtitle, external_id, categories!inner(slug)')
  .eq('categories.slug', 'films')
  .is('image_url', null);
if (error) throw error;

let fixed = 0;
for (const item of items) {
  const isQid = /^Q\d+$/.test(item.external_id ?? '');
  const year = /^\d{4}$/.test(item.subtitle ?? '') ? item.subtitle : null;
  const article = isQid ? await wikiTitleForQid(item.external_id) : await searchFilmArticle(item.title, year);
  const poster = article ? await posterForArticle(article) : null;
  await sleep(300);

  if (!poster) {
    console.log(`no poster: ${item.title}`);
    continue;
  }
  const { error: upErr } = await db.from('items').update({ image_url: poster }).eq('id', item.id);
  if (upErr) console.log(`skip ${item.title}: ${upErr.message}`);
  else {
    fixed++;
    console.log(`ok: ${item.title} <- ${article}`);
  }
}

console.log(`Done. ${fixed}/${items.length} posters added.`);
