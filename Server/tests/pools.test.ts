// Database tests for the pools / vote log migration, run on a real Postgres (PGlite).
import { beforeAll, describe, expect, test } from 'vitest';
import { eloDelta, INITIAL_SCORE } from '../../src/lib/elo';
import { applyMigrations, asAnon, asUser, createDb, type Db } from './db';

const POOLS_MIGRATION = '20261209000001_pools_vote_log.sql';
const U1 = '00000000-0000-0000-0000-000000000001';
const U2 = '00000000-0000-0000-0000-000000000002';
const U3 = '00000000-0000-0000-0000-000000000003';
// enough items that nobody runs out of new pairs (a user never votes the same pair twice)
const FILMS = 30;
const SERIES = 16;

interface Matchup {
  matchup_id: string;
  items: { id: string; score: number; matches: number }[];
}
interface VoteResult {
  winner_id: string;
  loser_id: string;
  delta: number;
  k: number;
  winner_score: number;
  loser_score: number;
}
type Scores = Map<string, { score: number; matches: number; wins: number }>;

// Deterministic "random" picks so a failure is reproducible.
let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);

async function seedData(db: Db) {
  await db.exec(`insert into auth.users (id) values ('${U1}'), ('${U2}'), ('${U3}');`);
  const films = Array.from({ length: FILMS }, (_, i) => `('Film ${i}', 'F${i}')`).join(',');
  const series = Array.from({ length: SERIES }, (_, i) => `('Series ${i}', 'S${i}')`).join(',');
  await db.exec(`
    insert into items (category_id, title, external_id)
    select (select id from categories where slug = 'films'), t, e from (values ${films}) v(t, e);
    insert into items (category_id, title, external_id)
    select (select id from categories where slug = 'series'), t, e from (values ${series}) v(t, e);
  `);
}

async function castVote(db: Db, user: string, slug: string): Promise<VoteResult> {
  return asUser(db, user, async (tx) => {
    const m = (await tx.query<{ m: Matchup }>('select get_matchup($1) as m', [slug])).rows[0].m;
    const winner = m.items[rnd() < 0.5 ? 0 : 1].id;
    return (await tx.query<{ r: VoteResult }>('select vote($1, $2) as r', [m.matchup_id, winner])).rows[0].r;
  });
}

async function castVotes(db: Db, n: number, users = [U1, U2, U3], slugs = ['films', 'series']) {
  for (let i = 0; i < n; i++) await castVote(db, users[i % users.length], slugs[Math.floor(rnd() * slugs.length)]);
}

/** Scores of one pool as stored in pool_scores. */
async function poolScores(db: Db, slug: string, kind: 'global' | 'user', user?: string): Promise<Scores> {
  const { rows } = await db.query<{ item_id: string; score: number; matches: number; wins: number }>(
    `select s.item_id, s.score, s.matches, s.wins from pool_scores s
       join pools p on p.id = s.pool_id join categories c on c.id = p.category_id
      where c.slug = $1 and p.kind = $2 and p.user_id is not distinct from $3::uuid`,
    [slug, kind, user ?? null],
  );
  return new Map(rows.map((r) => [r.item_id, { score: r.score, matches: r.matches, wins: r.wins }]));
}

/** The same pool computed in TypeScript (src/lib/elo.ts) from the vote log. */
async function replayInTs(db: Db, slug: string, user?: string): Promise<Scores> {
  const { rows } = await db.query<{ winner_id: string; loser_id: string }>(
    `select v.winner_id, v.loser_id from votes v join categories c on c.id = v.category_id
      where c.slug = $1 and ($2::uuid is null or v.user_id = $2::uuid)
        and v.id > coalesce((select max(after_vote_id) from score_resets r where r.category_id = c.id), 0)
      order by v.id`,
    [slug, user ?? null],
  );
  const s: Scores = new Map();
  const get = (id: string) => {
    if (!s.has(id)) s.set(id, { score: INITIAL_SCORE, matches: 0, wins: 0 });
    return s.get(id)!;
  };
  for (const v of rows) {
    const w = get(v.winner_id);
    const l = get(v.loser_id);
    const { delta } = eloDelta(w, l);
    w.score += delta;
    w.matches += 1;
    w.wins += 1;
    l.score -= delta;
    l.matches += 1;
  }
  return s;
}

const sorted = (s: Scores) => [...s.entries()].sort(([a], [b]) => a.localeCompare(b));
const violations = async (db: Db) => (await db.query('select * from elo_invariant_violations')).rows;

describe('upgrade from the old schema', () => {
  test('votes cast before the migration become the global and personal pools', async () => {
    const db = await createDb({ until: POOLS_MIGRATION });
    await seedData(db);
    await castVotes(db, 40);
    const old = await db.query<{ id: string; score: number; matches: number; wins: number }>(
      `select i.id, i.score, i.matches, i.wins from items i join categories c on c.id = i.category_id
        where c.slug = 'films' and i.matches > 0`,
    );

    await applyMigrations(db, { from: POOLS_MIGRATION });

    const global = await poolScores(db, 'films', 'global');
    expect(global.size).toBe(old.rows.length);
    // same matches / wins; the scores follow the latest formula (a later migration replays every vote)
    for (const r of old.rows) expect({ ...global.get(r.id), score: 0 }).toEqual({ score: 0, matches: r.matches, wins: r.wins });
    expect(sorted(global)).toEqual(sorted(await replayInTs(db, 'films')));
    expect(sorted(await poolScores(db, 'films', 'user', U2))).toEqual(sorted(await replayInTs(db, 'films', U2)));
    expect(await violations(db)).toEqual([]);
  });
});

describe('pools', () => {
  let db: Db;
  beforeAll(async () => {
    db = await createDb();
    await seedData(db);
    await castVotes(db, 300);
  });

  test('every pool stays zero-sum', async () => {
    expect(await violations(db)).toEqual([]);
    const { rows } = await db.query<{ n: number }>('select count(*)::int as n from pool_scores');
    expect(rows[0].n).toBeGreaterThan(0);
  });

  test('global pool = the TypeScript ELO replayed over all votes', async () => {
    for (const slug of ['films', 'series']) {
      expect(sorted(await poolScores(db, slug, 'global'))).toEqual(sorted(await replayInTs(db, slug)));
    }
  });

  test('personal pool = the TypeScript ELO replayed over that user\'s votes', async () => {
    for (const user of [U1, U2, U3]) {
      expect(sorted(await poolScores(db, 'films', 'user', user))).toEqual(sorted(await replayInTs(db, 'films', user)));
    }
  });

  test('vote() returns the global result', async () => {
    const r = await castVote(db, U1, 'films');
    const g = await poolScores(db, 'films', 'global');
    expect(g.get(r.winner_id)!.score).toBe(r.winner_score);
    expect(g.get(r.loser_id)!.score).toBe(r.loser_score);
    expect(r.winner_score - r.delta + (r.loser_score + r.delta)).toBe(r.winner_score + r.loser_score);
  });

  test('item_rankings shows the global pool, unrated items at 1000', async () => {
    const { rows } = await db.query<{ id: string; score: number; matches: number; rank: number | null; min_matches: number }>(
      `select id, score, matches, rank, min_matches from item_rankings where category_slug = 'films'`,
    );
    expect(rows).toHaveLength(FILMS);
    const g = await poolScores(db, 'films', 'global');
    for (const r of rows) {
      expect(r.score).toBe(g.get(r.id)?.score ?? 1000);
      expect(r.min_matches).toBe(10);
      expect(r.rank === null).toBe(r.matches < 10);
    }
  });

  test('recompute_scores() rebuilds exactly the same scores', async () => {
    const before = await db.query('select * from pool_scores order by pool_id, item_id');
    const summary = await db.query<{ category_slug: string; pool_kind: string; pool_count: number; votes_replayed: string }>(
      'select * from recompute_scores()',
    );
    const after = await db.query('select * from pool_scores order by pool_id, item_id');
    expect(after.rows).toEqual(before.rows);
    expect(summary.rows.find((r) => r.category_slug === 'films' && r.pool_kind === 'user')?.pool_count).toBe(3);
  });

  test('a new item joins at 1000 without breaking the invariant', async () => {
    await db.exec(`insert into items (category_id, title, external_id)
                   select id, 'Late film', 'F-late' from categories where slug = 'films'`);
    const { rows } = await db.query<{ score: number; rank: number | null }>(
      `select score, rank from item_rankings where title = 'Late film'`,
    );
    expect(rows).toEqual([{ score: 1000, rank: null }]);
    expect(await violations(db)).toEqual([]);
  });

  test('a new category gets its global pool', async () => {
    await db.exec(`insert into categories (slug, name) values ('podcasts', 'Podcasts')`);
    const { rows } = await db.query(`select p.kind from pools p join categories c on c.id = p.category_id where c.slug = 'podcasts'`);
    expect(rows).toEqual([{ kind: 'global' }]);
  });
});

describe('reset_scores()', () => {
  test('hard reset: deletes one category\'s votes and scores, later votes and recompute start from zero', async () => {
    const db = await createDb();
    await seedData(db);
    await castVotes(db, 80);
    const seriesVotes = `select count(*)::int as n from votes v join categories c on c.id = v.category_id where c.slug = 'series'`;
    const seriesVotesBefore = (await db.query<{ n: number }>(seriesVotes)).rows[0].n;
    const seriesBefore = sorted(await poolScores(db, 'series', 'global'));

    await db.query(`select reset_scores('films')`);

    expect((await poolScores(db, 'films', 'global')).size).toBe(0);
    expect((await poolScores(db, 'films', 'user', U1)).size).toBe(0);
    expect(sorted(await poolScores(db, 'series', 'global'))).toEqual(seriesBefore);
    expect((await db.query<{ n: number }>(seriesVotes)).rows[0].n).toBe(seriesVotesBefore);
    expect((await db.query(`select 1 from votes v join categories c on c.id = v.category_id where c.slug = 'films'`)).rows).toEqual([]);

    await castVotes(db, 30, [U1, U2], ['films']);
    const live = sorted(await poolScores(db, 'films', 'global'));
    expect(live).toEqual(sorted(await replayInTs(db, 'films')));
    expect([...live].reduce((n, [, s]) => n + s.matches, 0)).toBe(60); // 30 votes x 2 items

    await db.query('select recompute_scores()');
    expect(sorted(await poolScores(db, 'films', 'global'))).toEqual(live);
    expect(await violations(db)).toEqual([]);
  });
});

describe('security', () => {
  let db: Db;
  beforeAll(async () => {
    db = await createDb();
    await seedData(db);
    await castVotes(db, 30, [U1, U2], ['films']);
  });

  test('anyone reads the global ranking; personal pools only by their owner', async () => {
    const anon = await asAnon(db, (tx) => tx.query<{ kind: string }>('select distinct p.kind from pool_scores s join pools p on p.id = s.pool_id'));
    expect(anon.rows).toEqual([{ kind: 'global' }]);
    const asU1 = await asUser(db, U1, (tx) =>
      tx.query<{ user_id: string | null }>(`select distinct p.user_id from pool_scores s join pools p on p.id = s.pool_id`),
    );
    expect(asU1.rows.map((r) => r.user_id).sort()).toEqual([null, U1].sort());
    const ranking = await asAnon(db, (tx) => tx.query(`select 1 from item_rankings where category_slug = 'films'`));
    expect(ranking.rows.length).toBe(FILMS);
  });

  test('clients cannot write scores or run recompute / reset / elo_apply', async () => {
    for (const sql of [
      'select recompute_scores()',
      `select reset_scores('films')`,
      `select elo_apply(gen_random_uuid(), gen_random_uuid(), gen_random_uuid())`,
      `insert into pool_scores (pool_id, item_id) select p.id, i.id from pools p, items i limit 1`,
      `insert into votes (matchup_id, category_id, winner_id, loser_id) select null, null, null, null`,
    ]) {
      await expect(asUser(db, U1, (tx) => tx.query(sql)), sql).rejects.toThrow();
    }
    // RLS has no update/delete policy: such statements silently match no row
    const before = (await db.query('select * from pool_scores order by pool_id, item_id')).rows;
    await asUser(db, U1, (tx) => tx.exec('update pool_scores set score = 5000; delete from pool_scores;'));
    expect((await db.query('select * from pool_scores order by pool_id, item_id')).rows).toEqual(before);
  });

  test("a user cannot vote someone else's matchup", async () => {
    const m = await asUser(db, U1, async (tx) => (await tx.query<{ m: Matchup }>(`select get_matchup('films') as m`)).rows[0].m);
    await expect(
      asUser(db, U2, (tx) => tx.query('select vote($1, $2)', [m.matchup_id, m.items[0].id])),
    ).rejects.toThrow(/Unknown matchup/);
  });
});

describe('my_item_rankings (personal leaderboard)', () => {
  let db: Db;
  beforeAll(async () => {
    db = await createDb();
    await seedData(db);
    await castVotes(db, 60, [U1, U2], ['films']);
  });

  type Row = { id: string; score: number; matches: number; wins: number; rank: number | null; tier: string | null; min_matches: number };
  const mine = (user: string, slug = 'films') =>
    asUser(db, user, async (tx) =>
      (await tx.query<Row>(`select id, score, matches, wins, rank, tier, min_matches from my_item_rankings where category_slug = $1`, [slug])).rows,
    );

  test("shows the signed-in user's own pool, ranked", async () => {
    for (const user of [U1, U2]) {
      const rows = await mine(user);
      expect(rows).toHaveLength(FILMS);
      const own = await poolScores(db, 'films', 'user', user);
      const rated = rows.filter((r) => r.matches >= 3);
      expect(rated.length).toBeGreaterThan(0);
      for (const r of rows) {
        const s = own.get(r.id);
        expect(r.score).toBe(s?.score ?? 1000);
        expect(r.matches).toBe(s?.matches ?? 0);
        expect(r.min_matches).toBe(3);
        expect(r.rank === null).toBe(r.matches < 3);
        if (r.rank !== null) expect(r.rank).toBe(rated.filter((o) => o.score > r.score).length + 1);
      }
      expect(rows.reduce((sum, r) => sum + r.score - 1000, 0)).toBe(0);
    }
    expect(await mine(U1)).not.toEqual(await mine(U2));
  });

  test('a user with no votes sees every item at 1000, not ranked', async () => {
    const rows = await mine(U3);
    expect(rows).toHaveLength(FILMS);
    expect(rows.every((r) => r.score === 1000 && r.rank === null && r.tier === null)).toBe(true);
  });

  test('unseen items are hidden unless they already have personal matches', async () => {
    const [voted, fresh] = await asUser(db, U3, async (tx) => {
      const m = (await tx.query<{ m: Matchup }>(`select get_matchup('films') as m`)).rows[0].m;
      await tx.query('select vote($1, $2)', [m.matchup_id, m.items[0].id]);
      const other = (await tx.query<{ id: string }>(
        `select id from items i where i.id <> all($1::uuid[]) and i.category_id = (select id from categories where slug = 'films') limit 1`,
        [m.items.map((i) => i.id)],
      )).rows[0].id;
      return [m.items[0].id, other];
    });
    await asUser(db, U3, (tx) =>
      tx.query(`insert into user_unseen (user_id, item_id) values ($1, $2), ($1, $3)`, [U3, voted, fresh]),
    );
    const ids = (await mine(U3)).map((r) => r.id);
    expect(ids).toContain(voted);
    expect(ids).not.toContain(fresh);
    expect(ids).toHaveLength(FILMS - 1);
  });

  test('guests without a session cannot read it', async () => {
    await expect(asAnon(db, (tx) => tx.query('select 1 from my_item_rankings'))).rejects.toThrow();
  });
});

describe('rank rules and pairs', () => {
  const smallDb = async (films: number) => {
    const db = await createDb();
    await db.exec(`insert into auth.users (id) values ('${U1}'), ('${U2}');`);
    const rows = Array.from({ length: films }, (_, i) => `('Film ${i}', 'F${i}')`).join(',');
    await db.exec(`insert into items (category_id, title, external_id)
                   select (select id from categories where slug = 'films'), t, e from (values ${rows}) v(t, e);`);
    return db;
  };
  const matchup = (db: Db, user: string) =>
    asUser(db, user, async (tx) => (await tx.query<{ m: Matchup }>(`select get_matchup('films') as m`)).rows[0].m);
  const pairOf = (m: Matchup) => m.items.map((i) => i.id).sort().join('|');

  test('a user is never offered a pair twice, and runs out after every pair', async () => {
    const db = await smallDb(5); // 10 pairs
    const seen = new Set<string>();
    for (let i = 0; i < 10; i++) {
      const m = await matchup(db, U1);
      expect(seen.has(pairOf(m))).toBe(false);
      seen.add(pairOf(m));
      await asUser(db, U1, (tx) => tx.query('select vote($1, $2)', [m.matchup_id, m.items[0].id]));
    }
    await expect(matchup(db, U1)).rejects.toThrow(/No new pairs left/);
    // another user still gets pairs
    expect((await matchup(db, U2)).items).toHaveLength(2);
  });

  test('voting the same pair twice is refused, even through two open matchups', async () => {
    const db = await smallDb(2);
    const m1 = await matchup(db, U1);
    const m2 = await matchup(db, U1);
    expect(pairOf(m1)).toBe(pairOf(m2));
    await asUser(db, U1, (tx) => tx.query('select vote($1, $2)', [m1.matchup_id, m1.items[0].id]));
    await expect(
      asUser(db, U1, (tx) => tx.query('select vote($1, $2)', [m2.matchup_id, m2.items[0].id])),
    ).rejects.toThrow(/already voted this pair/);
  });

  test('a reset makes earlier pairs available again', async () => {
    const db = await smallDb(2);
    const m = await matchup(db, U1);
    await asUser(db, U1, (tx) => tx.query('select vote($1, $2)', [m.matchup_id, m.items[0].id]));
    await expect(matchup(db, U1)).rejects.toThrow(/No new pairs left/);
    await db.query(`select reset_scores('films')`);
    expect((await matchup(db, U1)).items).toHaveLength(2);
  });

  test('two votes issued on the same old scores are applied on the latest scores', async () => {
    const db = await smallDb(3);
    const m1 = await matchup(db, U1); // both matchups show every item at 1000
    const m2 = await matchup(db, U2);
    const shared = m1.items.find((i) => m2.items.some((j) => j.id === i.id))!.id;
    const r1 = await asUser(db, U1, async (tx) => (await tx.query<{ r: VoteResult }>('select vote($1, $2) as r', [m1.matchup_id, shared])).rows[0].r);
    const r2 = await asUser(db, U2, async (tx) => (await tx.query<{ r: VoteResult }>('select vote($1, $2) as r', [m2.matchup_id, shared])).rows[0].r);
    expect(r1.winner_score).toBe(1000 + r1.delta);
    expect(r2.winner_score).toBe(r1.winner_score + r2.delta); // not 1000 + delta: second vote saw the first
    expect(r2.delta).toBeLessThan(r1.delta); // the favourite gains less
    expect(await violations(db)).toEqual([]);
  });

  test('the rank threshold is a server setting, and tier S is the top 2%', async () => {
    const db = await smallDb(3);
    const m = await matchup(db, U1);
    await asUser(db, U1, (tx) => tx.query('select vote($1, $2)', [m.matchup_id, m.items[0].id]));
    const ranked = async () =>
      (await db.query<{ n: number }>(`select count(rank)::int as n from item_rankings where category_slug = 'films'`)).rows[0].n;
    expect(await ranked()).toBe(0);
    await db.exec(`update settings set value = 1 where key = 'rank_min_matches_global'`);
    expect(await ranked()).toBe(2);
    const tiers = (await db.query<{ t: string }>(`select elo_tier(r, 100) as t from generate_series(1, 100) r`)).rows.map((r) => r.t);
    expect(tiers.filter((t) => t === 'S')).toHaveLength(2);
    expect(tiers.filter((t) => t === 'A')).toHaveLength(8);
  });

  test('clients can read settings but not change them', async () => {
    const db = await smallDb(2);
    const read = await asAnon(db, (tx) => tx.query('select key from settings'));
    expect(read.rows.length).toBeGreaterThanOrEqual(2);
    await expect(asUser(db, U1, (tx) => tx.query(`update settings set value = 0`))).rejects.toThrow();
    await expect(asUser(db, U1, (tx) => tx.query(`insert into settings values ('x', 1)`))).rejects.toThrow();
  });
});
