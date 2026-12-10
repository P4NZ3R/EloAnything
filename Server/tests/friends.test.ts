// Friend profiles (migration 20261210000001).
import { beforeEach, describe, expect, test } from 'vitest';
import { asUser, createDb, type Db } from './db';

const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const C = '00000000-0000-0000-0000-00000000000c';

interface Board { id: string; score: number; matches: number; rank: number | null; tier: string | null }
interface Profile {
  user_id: string;
  name: string;
  groups: string[];
  min_matches: number;
  taste: { same: number; total: number };
  ranking: (Board & { title: string })[];
  common: { id: string; mine: Board; theirs: Board }[];
  suggestions: Board[];
}

let items: string[] = [];

async function setup() {
  const db = await createDb();
  await db.exec(`insert into auth.users (id, is_anonymous) values ('${A}', false), ('${B}', false), ('${C}', false);
                 insert into profiles (user_id, display_name) values ('${A}', 'Ann'), ('${B}', 'Bob'), ('${C}', 'Cat');`);
  const rows = Array.from({ length: 8 }, (_, i) => `('Film ${i}', 'F${i}')`).join(',');
  items = (await db.query<{ id: string }>(
    `insert into items (category_id, title, external_id)
     select (select id from categories where slug = 'films'), t, e from (values ${rows}) v(t, e) returning id`)).rows.map((r) => r.id);
  return db;
}

/** user votes winner over loser (matchup issued directly, so the pair is chosen by the test) */
async function vote(db: Db, user: string, winner: number, loser: number) {
  const { rows } = await db.query<{ id: string }>(
    `insert into matchups (category_id, item_a, item_b, user_id)
     values ((select id from categories where slug = 'films'), $1, $2, $3) returning id`, [items[winner], items[loser], user]);
  await asUser(db, user, (tx) => tx.query('select vote($1, $2)', [rows[0].id, items[winner]]));
}

const profile = (db: Db, user: string, friend: string) =>
  asUser(db, user, async (tx) =>
    (await tx.query<{ p: Profile }>(`select friend_profile($1, 'films') as p`, [friend])).rows[0].p);

async function group(db: Db, ...users: string[]) {
  const g = await asUser(db, users[0], async (tx) =>
    (await tx.query<{ g: { invite_code: string } }>(`select create_group('Movie night') as g`)).rows[0].g);
  for (const u of users.slice(1)) await asUser(db, u, (tx) => tx.query('select join_group($1)', [g.invite_code]));
}

describe('friend profiles', () => {
  let db: Db;
  beforeEach(async () => {
    db = await setup();
    await group(db, A, B);
    // Bob: a full round robin of items 0-5 (every item 5 matches, rated), lower index wins
    for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) await vote(db, B, i, j);
    // Ann: agrees on 0>1, disagrees on 2>3 (picks 3), and votes on 6>7 which Bob never saw
    await vote(db, A, 0, 1);
    await vote(db, A, 3, 2);
    await vote(db, A, 6, 7);
  });

  test('only fellow group members (not yourself, not strangers)', async () => {
    await expect(profile(db, C, A)).rejects.toThrow(/share a group/);
    await expect(profile(db, A, C)).rejects.toThrow(/share a group/);
    await expect(profile(db, A, A)).rejects.toThrow(/share a group/);
    const p = await profile(db, A, B);
    expect(p).toMatchObject({ user_id: B, name: 'Bob', groups: ['Movie night'] });
  });

  test("their ranking is their own personal board", async () => {
    const p = await profile(db, A, B);
    const own = await asUser(db, B, async (tx) => (await tx.query<Board>(
      `select id, score, matches, rank, tier from my_item_rankings
        where category_slug = 'films' and matches > 0 order by score desc, title`)).rows);
    expect(p.ranking.map(({ id, score, matches, rank, tier }) => ({ id, score, matches, rank: rank === null ? null : String(rank), tier })))
      .toEqual(own.map((r) => ({ ...r, rank: r.rank === null ? null : String(r.rank) })));
    expect(p.ranking).toHaveLength(6);
    expect(p.ranking[0]).toMatchObject({ id: items[0], title: 'Film 0', tier: 'S' });
  });

  test('items in common, biggest disagreement first; taste match on shared duels', async () => {
    const p = await profile(db, A, B);
    expect(p.common.map((c) => c.id).sort()).toEqual([items[0], items[1], items[2], items[3]].sort());
    const gaps = p.common.map((c) => Math.abs(c.theirs.score - c.mine.score));
    expect(gaps).toEqual([...gaps].sort((x, y) => y - x));
    expect(p.taste).toEqual({ same: 1, total: 2 });
    // seen from Bob's side it is the same match
    expect((await profile(db, B, A)).taste).toEqual({ same: 1, total: 2 });
  });

  test("suggestions: their rated items above 1000 that you have not voted or marked not seen", async () => {
    const p = await profile(db, A, B);
    // Bob's items 0-5: 0,1,2 are above 1000; Ann voted 0-3 -> no suggestion among them; 4 and 5 are below 1000
    expect(p.suggestions).toEqual([]);
    // Cat (new member) sees Bob's top items, minus one she marked as not seen
    const code = (await db.query<{ invite_code: string }>('select invite_code from groups')).rows[0].invite_code;
    await asUser(db, C, (tx) => tx.query('select join_group($1)', [code]));
    await db.query('insert into user_unseen (user_id, item_id) values ($1, $2)', [C, items[1]]);
    const forCat = await profile(db, C, B);
    expect(forCat.suggestions.map((s) => s.id)).toEqual([items[0], items[2]]);
    expect(forCat.suggestions.every((s) => s.score > 1000 && s.rank !== null)).toBe(true);
  });

  test('my_groups lists member ids for profile links', async () => {
    const groups = await asUser(db, A, async (tx) =>
      (await tx.query<{ g: { members: { user_id: string; is_me: boolean }[] }[] }>('select my_groups() as g')).rows[0].g);
    expect(groups[0].members).toEqual([
      expect.objectContaining({ user_id: A, is_me: true }),
      expect.objectContaining({ user_id: B, is_me: false }),
    ]);
  });
});
