// Hard reset (migration 20261211000001): reset_scores() deletes a category's votes, keeps coins and "seen".
import { expect, test } from 'vitest';
import { asUser, createDb, type Db } from './db';

const U = '00000000-0000-0000-0000-0000000000e1';
const G = '00000000-0000-0000-0000-0000000000e2';

async function setup() {
  const db = await createDb();
  await db.exec(`insert into auth.users (id, is_anonymous) values ('${U}', false), ('${G}', true)`);
  for (const slug of ['films', 'series']) {
    const rows = Array.from({ length: 8 }, (_, i) => `('${slug} ${i}', '${slug}${i}')`).join(',');
    await db.query(`insert into items (category_id, title, external_id)
                    select (select id from categories where slug = '${slug}'), t, e from (values ${rows}) v(t, e)`);
  }
  return db;
}

async function vote(db: Db, user: string, slug: string, n: number) {
  for (let i = 0; i < n; i++) {
    await asUser(db, user, async (tx) => {
      const m = (await tx.query<{ m: { matchup_id: string; items: { id: string }[] } }>('select get_matchup($1) as m', [slug])).rows[0].m;
      await tx.query('select vote($1, $2)', [m.matchup_id, m.items[0].id]);
    });
  }
}
const coins = (db: Db, user: string) =>
  asUser(db, user, async (tx) => (await tx.query<{ c: { balance: number; votes: number; votes_to_bonus: number } }>('select my_coins() as c')).rows[0].c);
const count = async (db: Db, sql: string) => (await db.query<{ n: number }>(`select count(*)::int as n from (${sql}) x`)).rows[0].n;

test('hard reset: votes gone, voted items stay seen, coins and the vote count go on', async () => {
  const db = await setup();
  await vote(db, U, 'films', 12);
  await vote(db, U, 'series', 3);
  expect(await coins(db, U)).toMatchObject({ balance: 5, votes: 15, votes_to_bonus: 5 });
  const voted = await count(db, `select distinct x from votes v join categories c on c.id = v.category_id,
                                  unnest(array[winner_id, loser_id]) x where c.slug = 'films'`);

  expect((await db.query<{ r: string }>(`select reset_scores('films') as r`)).rows[0].r).toMatch(/12 votes deleted/);
  expect(await count(db, `select 1 from votes v join categories c on c.id = v.category_id where c.slug = 'films'`)).toBe(0);
  expect(await count(db, `select 1 from votes v join categories c on c.id = v.category_id where c.slug = 'series'`)).toBe(3);
  expect(await count(db, `select 1 from user_seen where user_id = '${U}'`)).toBe(voted);
  expect(await count(db, `select 1 from rank_snapshot_days d join categories c on c.id = d.category_id where c.slug = 'films'`)).toBe(0);
  expect(await count(db, `select 1 from item_score_history h join categories c on c.id = h.category_id where c.slug = 'films'`)).toBe(0);

  // coins kept, the count goes on: 5 more votes = the 20th vote = +5
  expect(await coins(db, U)).toMatchObject({ balance: 5, votes: 15, votes_to_bonus: 5 });
  await vote(db, U, 'films', 5);
  expect(await coins(db, U)).toMatchObject({ balance: 10, votes: 20 });

  // a rebuild of the coins gives the same
  await db.query(`select recompute_coins('${U}')`);
  expect((await coins(db, U)).balance).toBe(10);
});

test('a guest merge carries the votes deleted by a reset', async () => {
  const db = await setup();
  await vote(db, G, 'films', 9);
  await db.query(`select reset_scores('films')`);
  const token = await asUser(db, G, async (tx) => (await tx.query<{ t: string }>('select create_merge_token() as t')).rows[0].t);
  await vote(db, U, 'series', 1);
  await asUser(db, U, (tx) => tx.query('select merge_guest($1)', [token]));
  expect(await coins(db, U)).toMatchObject({ votes: 10, balance: 5 });
});

test('clients cannot run a reset', async () => {
  const db = await setup();
  await expect(asUser(db, U, (tx) => tx.query(`select reset_scores('films')`))).rejects.toThrow();
});

test('fresh start script (Server/manual/fresh_start.sql): all play data gone, accounts / groups / items kept', async () => {
  const { readFileSync } = await import('node:fs');
  const db = await setup();
  await db.exec(`insert into profiles (user_id, display_name) values ('${U}', 'Ann')`);
  const g = await asUser(db, U, async (tx) => (await tx.query<{ g: { id: string } }>(`select create_group('Crew') as g`)).rows[0].g);
  await vote(db, U, 'films', 12);
  await vote(db, G, 'series', 3);
  await asUser(db, U, (tx) => tx.query(`select get_daily('films')`));
  expect((await coins(db, U)).balance).toBeGreaterThan(0);

  await db.exec(readFileSync(new URL('../manual/fresh_start.sql', import.meta.url), 'utf8'));

  for (const t of ['votes', 'matchups', 'pool_scores', 'rank_snapshots', 'rank_snapshot_days', 'item_score_history',
    'daily_duels', 'daily_completions', 'coin_log', 'vote_offsets', 'user_seen', 'user_unseen', 'category_setups', 'score_resets']) {
    expect(await count(db, `select 1 from ${t}`), t).toBe(0);
  }
  expect(await coins(db, U)).toMatchObject({ balance: 0, votes: 0 });
  expect(await count(db, `select 1 from items`)).toBe(16);
  expect(await count(db, `select 1 from profiles`)).toBe(1);
  expect(await count(db, `select 1 from group_members where group_id = '${g.id}'`)).toBe(1);
  expect(await count(db, `select 1 from item_rankings where score <> 1000`)).toBe(0);
  // voting works again from scratch
  await vote(db, U, 'films', 2);
  expect(await count(db, `select 1 from votes`)).toBe(2);
});

test('fresh start script also runs on the live schema of today (before the coins / grid migrations)', async () => {
  const { readFileSync } = await import('node:fs');
  const db = await createDb({ until: '20261209000010_stricter_item_requests.sql' });
  await db.exec(readFileSync(new URL('../manual/fresh_start.sql', import.meta.url), 'utf8'));
  expect(await count(db, `select 1 from votes`)).toBe(0);
});
