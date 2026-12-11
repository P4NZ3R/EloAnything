// Friend groups (migration 20261209000007).
import { describe, expect, test } from 'vitest';
import { eloDelta, INITIAL_SCORE } from '../../src/lib/elo';
import { asUser, createDb, type Db } from './db';

const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const C = '00000000-0000-0000-0000-00000000000c';
const GUEST = '00000000-0000-0000-0000-0000000000ff';

interface Matchup { matchup_id: string; items: { id: string }[] }
interface Pick { name: string; pick: string }

async function setup() {
  const db = await createDb();
  await db.exec(`insert into auth.users (id, is_anonymous) values
                   ('${A}', false), ('${B}', false), ('${C}', false), ('${GUEST}', true);
                 insert into profiles (user_id, display_name) values ('${A}', 'Ann'), ('${B}', 'Bob'), ('${C}', 'Cat');`);
  const rows = Array.from({ length: 24 }, (_, i) => `('Film ${i}', 'F${i}')`).join(',');
  await db.exec(`insert into items (category_id, title, external_id)
                 select (select id from categories where slug = 'films'), t, e from (values ${rows}) v(t, e);`);
  return db;
}

async function vote(db: Db, user: string, n = 1, pickFirst = true) {
  for (let i = 0; i < n; i++) {
    await asUser(db, user, async (tx) => {
      const m = (await tx.query<{ m: Matchup }>(`select get_matchup('films') as m`)).rows[0].m;
      await tx.query('select vote($1, $2)', [m.matchup_id, m.items[pickFirst ? 0 : 1].id]);
    });
  }
}

const createGroup = (db: Db, user: string, name = 'Movie night') =>
  asUser(db, user, async (tx) =>
    (await tx.query<{ g: { id: string; invite_code: string } }>('select create_group($1) as g', [name])).rows[0].g);
const join = (db: Db, user: string, code: string) =>
  asUser(db, user, (tx) => tx.query('select join_group($1)', [code]));

const groupScores = async (db: Db, group: string) =>
  (await db.query<{ item_id: string; score: number; matches: number }>(
    `select s.item_id, s.score, s.matches from pool_scores s join pools p on p.id = s.pool_id
      where p.kind = 'group' and p.group_id = $1 order by s.item_id`, [group])).rows;

/** The group pool in TypeScript: every vote of its current members, in order. */
async function groupInTs(db: Db, group: string) {
  const { rows } = await db.query<{ winner_id: string; loser_id: string }>(
    `select winner_id, loser_id from votes
      where user_id in (select user_id from group_members where group_id = $1) order by id`, [group]);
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

describe('groups', () => {
  test('need an email account and a display name', async () => {
    const db = await setup();
    await expect(createGroup(db, GUEST)).rejects.toThrow(/need an account/);
    await db.exec(`delete from profiles where user_id = '${C}'`);
    await expect(createGroup(db, C)).rejects.toThrow(/display name/);
    await expect(createGroup(db, A, 'x')).rejects.toThrow(/2 to 40/);
    const g = await createGroup(db, A);
    expect(g.invite_code).toMatch(/^[2-9A-Z]{8}$/);
  });

  test("a group counts its members' votes, including those cast before joining", async () => {
    const db = await setup();
    await vote(db, A, 5);
    await vote(db, B, 7, false);
    await vote(db, C, 4);
    const g = await createGroup(db, A);
    expect(await groupScores(db, g.id)).toEqual(await groupInTs(db, g.id)); // A's earlier votes
    await join(db, B, g.invite_code.toLowerCase());
    expect(await groupScores(db, g.id)).toEqual(await groupInTs(db, g.id)); // + B's earlier votes
    await vote(db, A, 3);
    await vote(db, B, 3);
    await vote(db, C, 3); // C is not a member
    expect(await groupScores(db, g.id)).toEqual(await groupInTs(db, g.id));
    expect((await db.query('select * from elo_invariant_violations')).rows).toEqual([]);

    const before = await groupScores(db, g.id);
    await db.query('select * from recompute_scores()');
    expect(await groupScores(db, g.id)).toEqual(before);
  });

  test('leaving removes your votes from the group; the owner role passes on; the last one out deletes it', async () => {
    const db = await setup();
    await vote(db, A, 4);
    await vote(db, B, 4, false);
    const g = await createGroup(db, A);
    await join(db, B, g.invite_code);
    await asUser(db, A, (tx) => tx.query('select leave_group($1)', [g.id]));
    expect(await groupScores(db, g.id)).toEqual(await groupInTs(db, g.id));
    const roles = await db.query('select user_id, role from group_members where group_id = $1', [g.id]);
    expect(roles.rows).toEqual([{ user_id: B, role: 'owner' }]);
    await asUser(db, B, (tx) => tx.query('select leave_group($1)', [g.id]));
    expect((await db.query('select 1 from groups where id = $1', [g.id])).rows).toHaveLength(0);
    expect((await db.query(`select 1 from pools where group_id = $1`, [g.id])).rows).toHaveLength(0);
  });

  test('only members see the group, its rankings and the other members', async () => {
    const db = await setup();
    await vote(db, A, 6);
    const g = await createGroup(db, A);
    await join(db, B, g.invite_code);

    const seen = async (user: string) =>
      asUser(db, user, async (tx) => ({
        groups: (await tx.query('select id from groups')).rows.length,
        members: (await tx.query('select user_id from group_members')).rows.length,
        scores: (await tx.query(`select 1 from pool_scores s join pools p on p.id = s.pool_id where p.kind = 'group'`)).rows.length,
        ranking: (await tx.query(`select 1 from group_item_rankings where group_id = $1 and category_slug = 'films'`, [g.id])).rows.length,
        names: (await tx.query('select display_name from profiles order by 1')).rows.map((r) => (r as { display_name: string }).display_name),
      }));
    expect(await seen(B)).toMatchObject({ groups: 1, members: 2, ranking: 24, names: ['Ann', 'Bob'] });
    expect((await seen(B)).scores).toBeGreaterThan(0);
    expect(await seen(C)).toEqual({ groups: 0, members: 0, scores: 0, ranking: 0, names: ['Cat'] });

    const mine = await asUser(db, B, async (tx) => (await tx.query<{ g: unknown[] }>('select my_groups() as g')).rows[0].g);
    expect(mine).toEqual([{ id: g.id, name: 'Movie night', invite_code: g.invite_code, role: 'member',
      members: [{ user_id: A, name: 'Ann', role: 'owner', is_me: false }, { user_id: B, name: 'Bob', role: 'member', is_me: true }] }]);
  });

  test("after a vote you see what fellow members picked on that pair", async () => {
    const db = await setup();
    const g = await createGroup(db, A);
    await join(db, B, g.invite_code);
    // A votes a pair through a hand-made matchup, B and C then vote the same pair
    const pair = (await db.query<{ id: string }>('select id from items order by id limit 2')).rows.map((r) => r.id);
    const voteOn = async (user: string, winner: string) => {
      const id = crypto.randomUUID();
      await db.query(`insert into matchups (id, category_id, item_a, item_b, user_id)
                      select $1, id, $2, $3, $4 from categories where slug = 'films'`, [id, pair[0], pair[1], user]);
      return asUser(db, user, async (tx) =>
        (await tx.query<{ r: { stats: { group_picks: Pick[]; pair_votes: number } } }>('select vote($1, $2) as r', [id, winner])).rows[0].r);
    };
    expect((await voteOn(A, pair[0])).stats.group_picks).toEqual([]);
    const b = await voteOn(B, pair[1]);
    expect(b.stats.group_picks).toEqual([{ name: 'Ann', pick: pair[0] }]);
    const c = await voteOn(C, pair[0]); // not a member: sees the split, no names
    expect(c.stats.pair_votes).toBe(3);
    expect(c.stats.group_picks).toEqual([]);
  });

  test('limits: full group, too many groups', async () => {
    const db = await setup();
    await db.exec(`update settings set value = 1 where key = 'group_max_members';
                   update settings set value = 1 where key = 'groups_per_user';`);
    const g = await createGroup(db, A);
    await expect(join(db, B, g.invite_code)).rejects.toThrow(/full/);
    await expect(createGroup(db, A, 'Second')).rejects.toThrow(/already in 1 groups/);
    await expect(join(db, B, 'NOPE1234')).rejects.toThrow(/Unknown invite code/);
  });

  test('the matches needed for a group rank grow with the members', async () => {
    const db = await setup();
    await db.exec(`update settings set value = 2 where key = 'rank_min_matches_group'`);
    const g = await createGroup(db, A);
    await vote(db, A, 6);
    const board = () => asUser(db, A, async (tx) => (await tx.query<{ matches: number; rank: number | null; min_matches: number }>(
      `select matches, rank, min_matches from group_item_rankings where group_id = $1 and category_slug = 'films'`, [g.id])).rows);

    let rows = await board();
    expect(rows[0].min_matches).toBe(2);
    expect(rows.every((r) => (r.rank !== null) === (r.matches >= 2))).toBe(true);
    expect(rows.some((r) => r.rank !== null)).toBe(true);

    await join(db, B, g.invite_code);
    await join(db, C, g.invite_code);
    rows = await board();
    expect(rows[0].min_matches).toBe(6);
    expect(rows.every((r) => (r.rank !== null) === (r.matches >= 6))).toBe(true);
  });
});
