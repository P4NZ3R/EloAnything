// Categories from the database, first-time setup grid, seen items first (migration 20261210000004).
import { beforeEach, describe, expect, test } from 'vitest';
import { asUser, createDb, type Db } from './db';

const U = '00000000-0000-0000-0000-0000000000d1';
const GUEST = '00000000-0000-0000-0000-0000000000d2';

interface Setup { mode: 'first' | 'new'; items: { id: string; title: string }[] }

let films: string[] = [];

async function setup() {
  const db = await createDb();
  await db.exec(`insert into auth.users (id, is_anonymous) values ('${U}', false), ('${GUEST}', true);
                 update settings set value = 6 where key = 'setup_items';`);
  const rows = Array.from({ length: 20 }, (_, i) => `('Film ${String(i).padStart(2, '0')}', 'F${i}')`).join(',');
  films = (await db.query<{ id: string }>(
    `insert into items (category_id, title, external_id)
     select (select id from categories where slug = 'films'), t, e from (values ${rows}) v(t, e) returning id`)).rows.map((r) => r.id);
  return db;
}

const getSetup = (db: Db, user: string, slug = 'films') =>
  asUser(db, user, async (tx) => (await tx.query<{ s: Setup | null }>('select get_setup($1) as s', [slug])).rows[0].s);
const finish = (db: Db, user: string, shown: string[], seen: string[]) =>
  asUser(db, user, async (tx) =>
    (await tx.query<{ c: { balance: number } }>('select finish_setup($1, $2, $3) as c', ['films', shown, seen])).rows[0].c);
const matchup = (db: Db, user: string) =>
  asUser(db, user, async (tx) =>
    (await tx.query<{ m: { matchup_id: string; items: { id: string }[] } }>(`select get_matchup('films') as m`)).rows[0].m);

describe('categories from the database', () => {
  test('clients read question and seen word; hidden categories are invisible', async () => {
    const db = await setup();
    await db.exec(`update categories set hidden = true where slug = 'boardgames'`);
    const rows = await asUser(db, U, async (tx) => (await tx.query<{ slug: string; question: string; seen_word: string }>(
      `select slug, question, seen_word from categories where slug in ('films', 'videogames', 'boardgames') order by slug`)).rows);
    expect(rows).toEqual([
      { slug: 'films', question: 'Which film is better?', seen_word: 'seen' },
      { slug: 'videogames', question: 'Which video game is better?', seen_word: 'played' },
    ]);
  });
});

describe('first-time setup', () => {
  let db: Db;
  beforeEach(async () => {
    db = await setup();
  });

  test('the grid offers the best-known items; ticked = seen, the rest = not seen; +50 coins once', async () => {
    await db.exec(`insert into pool_scores (pool_id, item_id, score, matches, wins)
                   select p.id, '${films[19]}', 1000, 7, 3 from pools p
                     join categories c on c.id = p.category_id where c.slug = 'films' and p.kind = 'global'`);
    const s = await getSetup(db, U);
    expect(s!.mode).toBe('first');
    expect(s!.items).toHaveLength(6);
    expect(s!.items[0].id).toBe(films[19]); // most matches first
    const shown = s!.items.map((i) => i.id);

    expect((await finish(db, U, shown, shown.slice(0, 2))).balance).toBe(50);
    expect((await db.query('select item_id from user_seen where user_id = $1', [U])).rows).toHaveLength(2);
    expect((await db.query('select item_id from user_unseen where user_id = $1', [U])).rows).toHaveLength(4);
    expect(await getSetup(db, U)).toBeNull();

    // items added later are offered as "new", without coins this time
    await db.exec(`insert into items (category_id, title, external_id)
                   select id, 'Brand new', 'NEW1' from categories where slug = 'films'`);
    const again = await getSetup(db, U);
    expect(again).toMatchObject({ mode: 'new', items: [{ title: 'Brand new' }] });
    expect((await finish(db, U, [again!.items[0].id], [again!.items[0].id])).balance).toBe(50);
    expect(await getSetup(db, U)).toBeNull();
  });

  test('skipping the grid records it but pays nothing; coin state says guest or not', async () => {
    expect(await finish(db, GUEST, [], [])).toMatchObject({ balance: 0, guest: true, votes: 0 });
    expect(await getSetup(db, GUEST)).toBeNull();
    expect((await finish(db, U, [films[0]], [films[0]]))).toMatchObject({ balance: 50, guest: false });
  });

  test('review: current answers pre-ticked, changes both ways, no coins, keeps the "new items" date', async () => {
    const shown = (await getSetup(db, U))!.items.map((i) => i.id);
    await finish(db, U, shown, shown.slice(0, 2)); // 2 seen, 4 not seen
    const m = await matchup(db, U);
    await asUser(db, U, (tx) => tx.query('select vote($1, $2)', [m.matchup_id, m.items[0].id]));
    const doneAt = (await db.query<{ d: string }>('select done_at::text as d from category_setups')).rows[0].d;

    const review = () =>
      asUser(db, U, async (tx) =>
        (await tx.query<{ r: { mode: string; items: { id: string; seen: boolean }[] } }>(`select review_setup('films') as r`)).rows[0].r);
    const r = await review();
    expect(r.mode).toBe('review');
    expect(r.items).toHaveLength(6);
    const ticked = r.items.filter((i) => i.seen).map((i) => i.id);
    expect(new Set(ticked)).toEqual(new Set([shown[0], shown[1], ...m.items.map((i) => i.id)]));

    // untick a seen one (also a voted one), tick a "not seen" one
    const voted = m.items[0].id;
    const keep = ticked.filter((id) => id !== shown[0] && id !== voted);
    const notSeenBefore = r.items.find((i) => !i.seen)!.id;
    const c = await asUser(db, U, async (tx) =>
      (await tx.query<{ c: { balance: number } }>('select finish_setup($1, $2, $3, true) as c',
        ['films', r.items.map((i) => i.id), [...keep, notSeenBefore]])).rows[0].c);
    expect(c.balance).toBe(50); // no new coins

    const after = await review();
    expect(new Set(after.items.filter((i) => i.seen).map((i) => i.id))).toEqual(new Set([...keep, notSeenBefore]));
    expect((await db.query('select 1 from user_unseen where user_id = $1 and item_id = $2', [U, voted])).rows).toHaveLength(1);
    expect((await db.query<{ d: string }>('select done_at::text as d from category_setups')).rows[0].d).toBe(doneAt);
  });

  test('seen items are matched first', async () => {
    await finish(db, U, [films[3], films[11]], [films[3], films[11]]);
    for (let i = 0; i < 3; i++) {
      const m = await matchup(db, U);
      expect(m.items.map((x) => x.id).sort()).toEqual([films[3], films[11]].sort());
    }
  });

  test('someone who voted before the grid existed skips it', async () => {
    const m = await matchup(db, U);
    await asUser(db, U, (tx) => tx.query('select vote($1, $2)', [m.matchup_id, m.items[0].id]));
    expect(await getSetup(db, U)).toBeNull();
    expect((await db.query('select 1 from category_setups where user_id = $1', [U])).rows).toHaveLength(1);
  });

  test('a guest merge keeps the setup, the seen list and the setup coins', async () => {
    const s = await getSetup(db, GUEST);
    const shown = s!.items.map((i) => i.id);
    await finish(db, GUEST, shown, shown.slice(0, 3));
    const token = await asUser(db, GUEST, async (tx) => (await tx.query<{ t: string }>('select create_merge_token() as t')).rows[0].t);
    await asUser(db, U, (tx) => tx.query('select merge_guest($1)', [token]));
    expect(await getSetup(db, U)).toBeNull();
    expect((await db.query('select 1 from user_seen where user_id = $1', [U])).rows).toHaveLength(3);
    expect((await db.query(`select sum(amount)::int as s from coin_log where user_id = $1`, [U])).rows[0]).toEqual({ s: 50 });
  });

  test('clients cannot write seen lists or setups directly', async () => {
    await expect(asUser(db, U, (tx) => tx.query(`insert into user_seen (user_id, item_id) values ('${U}', '${films[0]}')`))).rejects.toThrow();
    await expect(asUser(db, U, (tx) => tx.query(`select get_setup('games')`))).rejects.toThrow(/Unknown category/);
  });
});
