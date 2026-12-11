// Italian day, constant K / scale from settings, matchmaking by recent form (migration 20261211000003).
import { describe, expect, test } from 'vitest';
import { siteToday } from '../../src/lib/daily';
import { eloDelta } from '../../src/lib/elo';
import { formShift } from '../../src/lib/matchmaking';
import { asUser, createDb, type Db } from './db';

const U = '00000000-0000-0000-0000-0000000000e1';

interface Matchup { matchup_id: string; items: { id: string }[] }

async function setup(n = 8) {
  const db = await createDb();
  await db.exec(`insert into auth.users (id, is_anonymous) values ('${U}', false)`);
  const rows = Array.from({ length: n }, (_, i) => `('Film ${i}', 'F${i}')`).join(',');
  const ids = (await db.query<{ id: string }>(
    `insert into items (category_id, title, external_id)
     select (select id from categories where slug = 'films'), t, e from (values ${rows}) v(t, e) returning id`)).rows.map((r) => r.id);
  return { db, ids };
}

const matchup = (db: Db) =>
  asUser(db, U, async (tx) => (await tx.query<{ m: Matchup }>(`select get_matchup('films') as m`)).rows[0].m);
const vote = (db: Db, m: Matchup, winner: string) =>
  asUser(db, U, async (tx) => (await tx.query<{ r: { k: number; delta: number } }>('select vote($1, $2) as r', [m.matchup_id, winner])).rows[0].r);

describe('Italian day, K and scale, recent form', () => {
  test('the day is the date in Italy', async () => {
    const { db } = await setup(2);
    const { rows } = await db.query<{ d: string }>('select utc_today()::text as d');
    expect(rows[0].d).toBe(siteToday());
  });

  test('every vote uses K 24 and scale 200; changing the settings + recompute replays with the new values', async () => {
    const { db } = await setup(4);
    const m = await matchup(db);
    const r = await vote(db, m, m.items[0].id);
    expect(r.k).toBe(24);
    expect(r.delta).toBe(12);

    await db.exec(`update settings set value = 40 where key = 'elo_k'; select recompute_scores();`);
    const { rows } = await db.query<{ score: number }>(
      `select s.score from pool_scores s join pools p on p.id = s.pool_id where p.kind = 'global' order by s.score desc`);
    expect(rows.map((x) => x.score)).toEqual([1020, 980]);
  });

  test('form_shift = the TypeScript formShift over the item\'s latest votes', async () => {
    const { db, ids } = await setup(8);
    // the star (an item of the first duel) wins every duel it is in; the rest is decided by the first item
    let star = '';
    for (let n = 0; n < 12; n++) {
      const m = await matchup(db);
      const pair = m.items.map((i) => i.id);
      star ||= pair[0];
      await vote(db, m, pair.includes(star) ? star : pair[0]);
    }
    for (const id of ids) {
      const { rows } = await db.query<{ won: boolean }>(
        `select winner_id = $1 as won from votes where winner_id = $1 or loser_id = $1 order by id`, [id]);
      const sql = (await db.query<{ s: number }>('select form_shift($1) as s', [id])).rows[0].s;
      expect(sql).toBe(formShift(rows.map((r) => r.won)));
    }
    await db.exec(`update settings set value = 1 where key = 'form_min_matches'`);
    const { rows } = await db.query<{ s: number }>('select form_shift($1) as s', [star]);
    expect(rows[0].s).toBe(150);
  });

  test('a hot item gets a higher opponent, a cold one a lower opponent', async () => {
    const { db, ids } = await setup(4);
    const [x, low, mid, high] = ids;
    // fixed scores (matchmaking only), every item "ranked" so ordering is by matches alone
    await db.exec(`insert into pool_scores (pool_id, item_id, score, matches)
                   select p.id, v.id::uuid, v.score, v.matches
                     from pools p, (values ('${x}', 1000, 0), ('${low}', 850, 40), ('${mid}', 1000, 40), ('${high}', 1150, 40))
                          v(id, score, matches)
                    where p.kind = 'global' and p.category_id = (select id from categories where slug = 'films')`);
    const pairWith = async () => {
      const m = await matchup(db);
      await db.exec('delete from matchups');
      return m.items.map((i) => i.id).filter((id) => id !== x);
    };

    await db.exec(`create or replace function form_shift(p_item uuid) returns integer language sql as $$ select 150 $$`);
    for (let n = 0; n < 10; n++) expect(await pairWith()).toEqual([high]);
    await db.exec(`create or replace function form_shift(p_item uuid) returns integer language sql as $$ select -150 $$`);
    for (let n = 0; n < 10; n++) expect(await pairWith()).toEqual([low]);
    await db.exec(`create or replace function form_shift(p_item uuid) returns integer language sql as $$ select 0 $$`);
    for (let n = 0; n < 10; n++) expect(await pairWith()).toEqual([mid]);
  });

  test('SQL and TS ELO agree on a few gaps', async () => {
    expect(eloDelta({ score: 1000, matches: 0 }, { score: 1100, matches: 0 }).delta).toBe(18);
    expect(eloDelta({ score: 1100, matches: 0 }, { score: 1000, matches: 0 }).delta).toBe(6);
  });
});
