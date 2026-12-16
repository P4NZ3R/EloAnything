// Categories from the database, first-time setup grid, seen items first (migration 20261210000004).
import { beforeEach, describe, expect, test } from 'vitest';
import { asUser, createDb, type Db } from './db';

const U = '00000000-0000-0000-0000-0000000000d1';
const GUEST = '00000000-0000-0000-0000-0000000000d2';

interface Setup { mode: 'daily' | 'review'; items: { id: string; title: string }[] }

let films: string[] = [];

async function setup() {
  const db = await createDb();
  await db.exec(`insert into auth.users (id, is_anonymous) values ('${U}', false), ('${GUEST}', true);
                 update settings set value = 6 where key = 'setup_items';
                 update settings set value = 1 where key = 'vote_seen_only';
                 update settings set value = 1 where key = 'daily_duels_per_category';`);
  const rows = Array.from({ length: 20 }, (_, i) => `('Film ${String(i).padStart(2, '0')}', 'F${i}')`).join(',');
  films = (await db.query<{ id: string }>(
    `insert into items (category_id, title, external_id)
     select (select id from categories where slug = 'films'), t, e from (values ${rows}) v(t, e) returning id`)).rows.map((r) => r.id);
  return db;
}

const getSetup = (db: Db, user: string, more = false) =>
  asUser(db, user, async (tx) => (await tx.query<{ s: Setup | null }>('select get_setup($1, $2) as s', ['films', more])).rows[0].s);
const finish = (db: Db, user: string, shown: string[], seen: string[]) =>
  asUser(db, user, async (tx) =>
    (await tx.query<{ c: { balance: number } }>('select finish_setup($1, $2, $3) as c', ['films', shown, seen])).rows[0].c);
const matchup = (db: Db, user: string) =>
  asUser(db, user, async (tx) =>
    (await tx.query<{ m: { matchup_id: string; items: { id: string }[] } }>(`select get_matchup('films') as m`)).rows[0].m);
const vote = (db: Db, user: string, m: { matchup_id: string; items: { id: string }[] }) =>
  asUser(db, user, (tx) => tx.query('select vote($1, $2)', [m.matchup_id, m.items[0].id]));
/** pretend today's grid was done yesterday (the next day comes) */
const nextDay = (db: Db) =>
  db.exec(`update category_setups set done_at = done_at - interval '1 day';
           update coin_log set ref = ((ref::date) - 1)::text where reason = 'setup'`);
const ids = (s: Setup | null) => s!.items.map((i) => i.id);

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

describe('daily "which have you seen?" grid', () => {
  let db: Db;
  beforeEach(async () => {
    db = await setup();
  });

  test("today's duel items first, then the best-known; ticked = seen, the rest = not seen", async () => {
    await db.exec(`insert into pool_scores (pool_id, item_id, score, matches, wins)
                   select p.id, '${films[19]}', 1000, 7, 3 from pools p
                     join categories c on c.id = p.category_id where c.slug = 'films' and p.kind = 'global'`);
    const s = await getSetup(db, U);
    expect(s!.mode).toBe('daily');
    expect(s!.items).toHaveLength(6);
    const duel = (await db.query<{ a: string; b: string }>('select item_a as a, item_b as b from daily_duels')).rows[0];
    expect(new Set(ids(s).slice(0, 2))).toEqual(new Set([duel.a, duel.b]));
    const rest = ids(s).slice(2);
    if (![duel.a, duel.b].includes(films[19])) expect(rest[0]).toBe(films[19]); // most matches next

    await finish(db, U, ids(s), ids(s).slice(0, 2));
    expect((await db.query('select item_id from user_seen where user_id = $1', [U])).rows).toHaveLength(2);
    expect((await db.query('select item_id from user_unseen where user_id = $1', [U])).rows).toHaveLength(4);
  });

  test('once a day; "show me more" any time; never an item already answered; 50 coins once a day', async () => {
    const first = await getSetup(db, U);
    expect((await finish(db, U, ids(first), ids(first).slice(0, 3))).balance).toBe(50);
    expect(await getSetup(db, U)).toBeNull(); // done for today

    const more = await getSetup(db, U, true);
    expect(more!.items).toHaveLength(6);
    expect(ids(more).some((id) => ids(first).includes(id))).toBe(false);
    expect((await finish(db, U, ids(more), [])).balance).toBe(50); // no second reward today

    await nextDay(db);
    const tomorrow = await getSetup(db, U);
    const answered = [...ids(first), ...ids(more)];
    expect(ids(tomorrow).some((id) => answered.includes(id))).toBe(false);
    expect((await finish(db, U, ids(tomorrow), ids(tomorrow))).balance).toBe(100);

    // 20 films: 18 answered, 2 left; then nothing
    const last = await getSetup(db, U, true);
    expect(last!.items).toHaveLength(2);
    await finish(db, U, ids(last), []);
    expect(await getSetup(db, U, true)).toBeNull();

    // an item added by someone else shows up in the next grid
    await nextDay(db);
    await db.exec(`insert into items (category_id, title, external_id) select id, 'Brand new', 'NEW1' from categories where slug = 'films'`);
    expect(await getSetup(db, U)).toMatchObject({ mode: 'daily', items: [{ title: 'Brand new' }] });
  });

  test('"Later" pays nothing and the grid comes back the next day; coin state says guest or not', async () => {
    expect(await finish(db, GUEST, [], [])).toMatchObject({ balance: 0, guest: true, votes: 0 });
    expect(await getSetup(db, GUEST)).toBeNull();
    await nextDay(db);
    expect((await getSetup(db, GUEST))!.items).toHaveLength(6);
    expect(await finish(db, U, [films[0]], [films[0]])).toMatchObject({ balance: 50, guest: false });
  });

  test('votes use only seen items; voted items count as seen; pairs never repeat', async () => {
    await expect(matchup(db, U)).rejects.toThrow(/No new pairs left/); // nothing marked yet
    await finish(db, U, [films[3], films[11], films[12]], [films[3], films[11], films[12]]);
    const seen = [films[3], films[11], films[12]];
    const pairs = new Set<string>();
    for (let i = 0; i < 3; i++) {
      const m = await matchup(db, U);
      expect(m.items.every((x) => seen.includes(x.id))).toBe(true);
      pairs.add(m.items.map((x) => x.id).sort().join('|'));
      await vote(db, U, m);
    }
    expect(pairs.size).toBe(3);
    await expect(matchup(db, U)).rejects.toThrow(/No new pairs left/);

    // voted items are not offered in the grid
    const g = await getSetup(db, U, true);
    expect(ids(g).some((id) => seen.includes(id))).toBe(false);

    // the old rule (setting 0): everything not marked "not seen"
    await db.exec(`update settings set value = 0 where key = 'vote_seen_only'`);
    const m = await matchup(db, U);
    expect(m.items.some((x) => !seen.includes(x.id))).toBe(true);
  });

  test('a guest merge keeps the answers and the day\'s coins', async () => {
    const s = await getSetup(db, GUEST);
    await finish(db, GUEST, ids(s), ids(s).slice(0, 3));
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

  test('the daily grid shows 50 items by default', async () => {
    expect((await db.query<{ v: number }>("select value as v from settings where key = 'setup_items'")).rows[0].v).toBe(6); // set by this file
    const fresh = await createDb();
    expect((await fresh.query<{ v: number }>("select value as v from settings where key = 'setup_items'")).rows[0].v).toBe(50);
  });

  test('review: current answers pre-ticked, changes both ways, no coins, keeps the "new items" date', async () => {
    const shown = ids(await getSetup(db, U));
    await finish(db, U, shown, shown.slice(0, 2)); // 2 seen, 4 not seen
    const m = await matchup(db, U);
    await vote(db, U, m);
    const doneAt = (await db.query<{ d: string }>('select done_at::text as d from category_setups')).rows[0].d;

    const review = () =>
      asUser(db, U, async (tx) =>
        (await tx.query<{ r: { mode: string; items: { id: string; title: string; seen: boolean }[] } }>(`select review_setup('films') as r`)).rows[0].r);
    const r = await review();
    expect(r.mode).toBe('review');
    // every film, sorted by title (the page adds a search box)
    expect(r.items).toHaveLength(20);
    expect(r.items.map((i) => i.title)).toEqual([...r.items.map((i) => i.title)].sort());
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

});
