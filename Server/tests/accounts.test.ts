// Display names and guest -> account merge (migration 20261209000006).
import { describe, expect, test } from 'vitest';
import { eloDelta, INITIAL_SCORE } from '../../src/lib/elo';
import { asAnon, asUser, createDb, type Db } from './db';

const GUEST = '00000000-0000-0000-0000-0000000000a1';
const ACCOUNT = '00000000-0000-0000-0000-0000000000b1';
const OTHER = '00000000-0000-0000-0000-0000000000c1';

async function setup() {
  const db = await createDb();
  await db.exec(`insert into auth.users (id, is_anonymous) values
                   ('${GUEST}', true), ('${ACCOUNT}', false), ('${OTHER}', false);`);
  const rows = Array.from({ length: 20 }, (_, i) => `('Film ${i}', 'F${i}')`).join(',');
  await db.exec(`insert into items (category_id, title, external_id)
                 select (select id from categories where slug = 'films'), t, e from (values ${rows}) v(t, e);`);
  return db;
}

async function vote(db: Db, user: string, n: number) {
  for (let i = 0; i < n; i++) {
    await asUser(db, user, async (tx) => {
      const m = (await tx.query<{ m: { matchup_id: string; items: { id: string }[] } }>(`select get_matchup('films') as m`)).rows[0].m;
      await tx.query('select vote($1, $2)', [m.matchup_id, m.items[i % 2].id]);
    });
  }
}

const scores = async (db: Db, where: string, params: unknown[] = []) =>
  (await db.query<{ item_id: string; score: number; matches: number }>(
    `select s.item_id, s.score, s.matches from pool_scores s join pools p on p.id = s.pool_id where ${where} order by s.item_id`,
    params,
  )).rows;

async function personalInTs(db: Db, user: string) {
  const { rows } = await db.query<{ winner_id: string; loser_id: string }>(
    'select winner_id, loser_id from votes where user_id = $1 order by id', [user]);
  const s = new Map<string, { score: number; matches: number }>();
  const get = (id: string) => s.get(id) ?? (s.set(id, { score: INITIAL_SCORE, matches: 0 }), s.get(id)!);
  for (const v of rows) {
    const w = get(v.winner_id);
    const l = get(v.loser_id);
    const { delta } = eloDelta(w, l);
    w.score += delta; w.matches += 1;
    l.score -= delta; l.matches += 1;
  }
  return [...s.entries()].map(([item_id, x]) => ({ item_id, ...x })).sort((a, b) => a.item_id.localeCompare(b.item_id));
}

describe('display names', () => {
  test('set your own name (2-24 chars, trimmed); nobody else reads it yet', async () => {
    const db = await setup();
    const name = await asUser(db, ACCOUNT, async (tx) =>
      (await tx.query<{ n: string }>(`select set_display_name('  Andrea   D ') as n`)).rows[0].n);
    expect(name).toBe('Andrea D');
    await expect(asUser(db, ACCOUNT, (tx) => tx.query(`select set_display_name('x')`))).rejects.toThrow(/2 to 24/);
    await expect(asUser(db, ACCOUNT, (tx) => tx.query(`select set_display_name($1)`, ['x'.repeat(25)]))).rejects.toThrow(/2 to 24/);
    const own = await asUser(db, ACCOUNT, (tx) => tx.query('select display_name from profiles'));
    expect(own.rows).toEqual([{ display_name: 'Andrea D' }]);
    expect((await asUser(db, OTHER, (tx) => tx.query('select 1 from profiles'))).rows).toHaveLength(0);
    await expect(asAnon(db, (tx) => tx.query(`select set_display_name('Anon')`))).rejects.toThrow();
  });
});

describe('guest merge', () => {
  test("moves the guest's votes, unseen items and completions; rebuilds the personal pool; global unchanged", async () => {
    const db = await setup();
    await vote(db, ACCOUNT, 6);
    await vote(db, GUEST, 8);
    await asUser(db, GUEST, (tx) => tx.query(`insert into user_unseen (user_id, item_id) select $1, id from items limit 2`, [GUEST]));
    const globalBefore = await scores(db, `p.kind = 'global'`);

    const token = await asUser(db, GUEST, async (tx) => (await tx.query<{ t: string }>('select create_merge_token() as t')).rows[0].t);
    const res = await asUser(db, ACCOUNT, async (tx) =>
      (await tx.query<{ r: { merged_votes: number } }>('select merge_guest($1) as r', [token])).rows[0].r);

    expect(res.merged_votes).toBe(8);
    expect((await db.query('select 1 from votes where user_id = $1', [GUEST])).rows).toHaveLength(0);
    expect((await db.query('select 1 from votes where user_id = $1', [ACCOUNT])).rows).toHaveLength(14);
    expect((await db.query('select 1 from user_unseen where user_id = $1', [ACCOUNT])).rows).toHaveLength(2);
    expect((await db.query(`select 1 from pools where user_id = $1`, [GUEST])).rows).toHaveLength(0);
    expect(await scores(db, `p.kind = 'global'`)).toEqual(globalBefore);
    expect(await scores(db, `p.kind = 'user' and p.user_id = $1`, [ACCOUNT])).toEqual(await personalInTs(db, ACCOUNT));
    expect((await db.query('select * from elo_invariant_violations')).rows).toEqual([]);

    // the token works once
    const again = await asUser(db, ACCOUNT, async (tx) =>
      (await tx.query<{ r: { merged_votes: number } }>('select merge_guest($1) as r', [token])).rows[0].r);
    expect(again.merged_votes).toBe(0);
  });

  test('only a guest can create a token, only a real account can use it, a random token does nothing', async () => {
    const db = await setup();
    await expect(asUser(db, ACCOUNT, (tx) => tx.query('select create_merge_token()'))).rejects.toThrow(/guest/);
    const token = await asUser(db, GUEST, async (tx) => (await tx.query<{ t: string }>('select create_merge_token() as t')).rows[0].t);
    await expect(asUser(db, GUEST, (tx) => tx.query('select merge_guest($1)', [token]))).rejects.toThrow(/Log in/);
    const r = await asUser(db, OTHER, async (tx) =>
      (await tx.query<{ r: { merged_votes: number } }>('select merge_guest(gen_random_uuid()) as r')).rows[0].r);
    expect(r.merged_votes).toBe(0);
    await expect(asUser(db, OTHER, (tx) => tx.query('select * from guest_merge_tokens'))).rejects.toThrow();
  });
});
