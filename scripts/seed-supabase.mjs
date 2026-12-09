// Insert the items of src/data/seed.json into Supabase (new items only; existing ones keep their scores).
// Needs SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY in .env. Usage: npm run db:seed
import { readFile } from 'node:fs/promises';
import { createClient } from '@supabase/supabase-js';

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) throw new Error('Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');

const seed = JSON.parse(await readFile('src/data/seed.json', 'utf8'));
const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

for (const [slug, items] of Object.entries(seed)) {
  const { data: cat, error } = await db.from('categories').select('id').eq('slug', slug).single();
  if (error) throw new Error(`Category "${slug}": ${error.message}`);
  const rows = items.map(({ external_id, title, subtitle, image_url }) => ({
    category_id: cat.id, external_id, title, subtitle, image_url,
  }));
  const { data, error: upErr } = await db
    .from('items')
    .upsert(rows, { onConflict: 'category_id,external_id', ignoreDuplicates: true })
    .select('id');
  if (upErr) throw upErr;
  const { count } = await db.from('items').select('id', { count: 'exact', head: true }).eq('category_id', cat.id);
  console.log(`${slug}: ${data?.length ?? 0} new, ${count} total`);
}
