// Item page and score history (migration 20261209000009).
import { describe, expect, test } from 'vitest';
import { asAnon, asUser, createDb, type Db } from './db';

const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';

interface Page {
  title: string;
  category_slug: string;
  global: { score: number; matches: number; rank: number | null; ranked: number };
  mine: { score: number; matches: number } | null;
  groups: { name: string; matches: number }[];
  history: { day: string; score: number }[];
}

async function setup() {
  const db = await createDb();
  await db.exec(`insert into auth.users (id, is_anonymous) values ('${A}', false), ('${B}', false);
                 insert into profiles (user_id, display_name) values ('${A}', 'Ann'), ('${B}', 'Bob');
                 update settings set value = 1 where key like 'rank_min_matches_%';`);
  const rows = Array.from({ length: 8 }, (_, i) => `('Film ${i}', 'F${i}')`).join(',');
  await db.exec(`insert into items (category_id, title, external_id)
                 select (select id from categories where slug = 'films'), t, e from (values ${rows}) v(t, e);`);
  return db;
}

async function vote(db: Db, user: string, n: number) {
  for (let i = 0; i < n; i++) {
    await asUser(db, user, async (tx) => {
      const m = (await tx.query<{ m: { matchup_id: string; items: { id: string }[] } }>(`select get_matchup('films') as m`)).rows[0].m;
      await tx.query('select vote($1, $2)', [m.matchup_id, m.items[0].id]);
    });
  }
}

const page = (db: Db, as: string | null, id: string) =>
  (as ? asUser : (d: Db, _u: string, fn: Parameters<typeof asAnon>[1]) => asAnon(d, fn))(db, as ?? '', async (tx) =>
    (await tx.query<{ p: Page }>('select item_page($1) as p', [id])).rows[0].p);

describe('item page', () => {
  test('global, personal and group numbers; guests see only global', async () => {
    const db = await setup();
    await vote(db, A, 6);
    await vote(db, B, 4);
    const g = await asUser(db, A, async (tx) =>
      (await tx.query<{ g: { id: string } }>(`select create_group('Club') as g`)).rows[0].g);
    const id = (await db.query<{ item_id: string }>(
      `select s.item_id from pool_scores s join pools p on p.id = s.pool_id
        where p.kind = 'user' and p.user_id = $1 order by s.matches desc limit 1`, [A])).rows[0].item_id;
    const global = (await db.query<{ score: number; matches: number; rank: number }>(
      'select score, matches, rank from item_rankings where id = $1', [id])).rows[0];

    const a = await page(db, A, id);
    expect(a.category_slug).toBe('films');
    expect(a.global).toMatchObject(global);
    expect(a.global.ranked).toBeGreaterThan(0);
    expect(a.mine!.matches).toBeGreaterThan(0);
    expect(a.groups).toHaveLength(1);
    expect(a.groups[0].name).toBe('Club');

    const b = await page(db, B, id); // not in the group
    expect(b.groups).toEqual([]);
    const anon = await page(db, null, id);
    expect(anon.global).toMatchObject(global);
    expect(anon.mine).toBeNull();
    expect(anon.groups).toEqual([]);
    expect(g.id).toBeTruthy();
  });

  test('score history: one point per day from the first-vote snapshot', async () => {
    const db = await setup();
    await vote(db, A, 4); // today's snapshot was taken before the first vote: nothing rated yet
    expect((await db.query('select * from item_score_history')).rows).toHaveLength(0);
    // pretend that snapshot was yesterday: the next vote takes today's, with the scores so far
    await db.exec(`update rank_snapshot_days set day = utc_today() - 1`);
    const before = (await db.query<{ item_id: string; score: number }>(
      `select s.item_id, s.score from pool_scores s join pools p on p.id = s.pool_id where p.kind = 'global' and s.matches > 0`)).rows;
    await vote(db, B, 1);
    const p = await page(db, A, before[0].item_id);
    expect(p.history).toHaveLength(1);
    expect(p.history[0].score).toBe(before[0].score);
  });
});
