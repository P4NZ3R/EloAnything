// Daily duels, streaks and post-vote stats (migration 20261209000004).
import { beforeEach, describe, expect, test } from 'vitest';
import { asAnon, asUser, createDb, type Db } from './db';

const U1 = '00000000-0000-0000-0000-000000000001';
const U2 = '00000000-0000-0000-0000-000000000002';

interface DailyItem { id: string; title: string; score: number }
interface Stats { pair_votes: number; pair_winner_votes: number; winner: { matches: number; wins: number }; loser: { matches: number; wins: number } }
interface Duel { slot: number; items: [DailyItem, DailyItem]; status: 'pending' | 'voted' | 'skipped'; my_pick: string | null; stats: Stats | null }
interface Streak { current: number; best: number; today_done: boolean }
interface Daily { day: string; duels: Duel[]; done: boolean; streak: Streak }

async function setup(films = 30) {
  const db = await createDb();
  await db.exec(`insert into auth.users (id) values ('${U1}'), ('${U2}');`);
  const rows = Array.from({ length: films }, (_, i) => `('Film ${i}', 'F${i}')`).join(',');
  await db.exec(`insert into items (category_id, title, external_id)
                 select (select id from categories where slug = 'films'), t, e from (values ${rows}) v(t, e);`);
  return db;
}

const getDaily = (db: Db, user: string) =>
  asUser(db, user, async (tx) => (await tx.query<{ d: Daily }>(`select get_daily('films') as d`)).rows[0].d);

const voteDaily = (db: Db, user: string, slot: number, winner: string) =>
  asUser(db, user, async (tx) =>
    (await tx.query<{ r: { vote: { winner_id: string; stats: Stats }; daily: Daily } }>(
      `select vote_daily('films', $1, $2) as r`, [slot, winner],
    )).rows[0].r,
  );

describe('daily duels', () => {
  let db: Db;
  beforeEach(async () => {
    db = await setup();
  });

  test('10 shared duels with 20 different items, the same for everyone', async () => {
    const d1 = await getDaily(db, U1);
    const d2 = await getDaily(db, U2);
    expect(d1.duels).toHaveLength(10);
    expect(new Set(d1.duels.flatMap((d) => d.items.map((i) => i.id))).size).toBe(20);
    expect(d2.duels.map((d) => d.items.map((i) => i.id))).toEqual(d1.duels.map((d) => d.items.map((i) => i.id)));
    expect(d1.duels.every((d) => d.status === 'pending')).toBe(true);
    expect(d1.done).toBe(false);
  });

  test('the set comes from the date seed: regenerating gives the same duels', async () => {
    const before = (await getDaily(db, U1)).duels.map((d) => d.items.map((i) => i.id));
    await db.exec('delete from daily_duels');
    const after = (await getDaily(db, U1)).duels.map((d) => d.items.map((i) => i.id));
    expect(after).toEqual(before);
  });

  test('voting every duel completes the day and starts a streak', async () => {
    const daily = await getDaily(db, U1);
    let last: Daily | null = null;
    for (const d of daily.duels) last = (await voteDaily(db, U1, d.slot, d.items[0].id)).daily;
    expect(last!.done).toBe(true);
    expect(last!.duels.every((d) => d.status === 'voted' && d.my_pick === d.items[0].id)).toBe(true);
    expect(last!.streak).toEqual({ current: 1, best: 1, today_done: true });
    expect((await getDaily(db, U2)).done).toBe(false);
  });

  test('a duel voted before counts as done; one with a not-seen item is skipped', async () => {
    const daily = await getDaily(db, U1);
    const [first, second] = daily.duels;
    // vote the first pair through normal voting
    await db.query(`insert into matchups (id, category_id, item_a, item_b, user_id)
                    select '11111111-1111-1111-1111-111111111111', id, $1, $2, $3 from categories where slug = 'films'`,
      [first.items[0].id, first.items[1].id, U1]);
    await asUser(db, U1, (tx) => tx.query(`select vote('11111111-1111-1111-1111-111111111111', $1)`, [first.items[1].id]));
    await asUser(db, U1, (tx) => tx.query('insert into user_unseen (user_id, item_id) values ($1, $2)', [U1, second.items[0].id]));

    const now = await getDaily(db, U1);
    expect(now.duels[0]).toMatchObject({ status: 'voted', my_pick: first.items[1].id });
    expect(now.duels[1].status).toBe('skipped');
    await expect(voteDaily(db, U1, first.slot, first.items[0].id)).rejects.toThrow(/already voted this pair/);
    await expect(voteDaily(db, U1, second.slot, second.items[1].id)).rejects.toThrow(/not seen/);

    let last: Daily | null = null;
    for (const d of now.duels.filter((x) => x.status === 'pending')) last = (await voteDaily(db, U1, d.slot, d.items[0].id)).daily;
    expect(last!.done).toBe(true);
  });

  test('after a vote: community split of the duel and item totals', async () => {
    const [d] = (await getDaily(db, U1)).duels;
    const [a, b] = d.items;
    const r1 = await voteDaily(db, U1, d.slot, a.id);
    expect(r1.vote.stats).toEqual({ pair_votes: 1, pair_winner_votes: 1,
      winner: { matches: 1, wins: 1 }, loser: { matches: 1, wins: 0 }, group_picks: [] });
    const r2 = await voteDaily(db, U2, d.slot, b.id);
    expect(r2.vote.stats).toMatchObject({ pair_votes: 2, pair_winner_votes: 1,
      winner: { matches: 2, wins: 1 }, loser: { matches: 2, wins: 1 } });
    // the daily list shows the split only for duels you voted
    expect(r2.daily.duels[0].stats?.pair_votes).toBe(2);
    expect(r2.daily.duels[1].stats).toBeNull();
  });

  test('normal vote() returns the stats too', async () => {
    const m = await asUser(db, U1, async (tx) =>
      (await tx.query<{ m: { matchup_id: string; items: { id: string }[] } }>(`select get_matchup('films') as m`)).rows[0].m);
    const r = await asUser(db, U1, async (tx) =>
      (await tx.query<{ r: { stats: Stats } }>('select vote($1, $2) as r', [m.matchup_id, m.items[0].id])).rows[0].r);
    expect(r.stats.pair_votes).toBe(1);
  });

  test('anonymous clients cannot use the daily RPCs; clients cannot write completions', async () => {
    await expect(asAnon(db, (tx) => tx.query(`select get_daily('films')`))).rejects.toThrow();
    await expect(
      asUser(db, U1, (tx) => tx.query(`insert into daily_completions (user_id, day, category_id)
                                        select $1, current_date, id from categories limit 1`, [U1])),
    ).rejects.toThrow();
  });
});

describe('streak', () => {
  test('counts consecutive days, stays alive until today is over, keeps the best', async () => {
    const db = await setup(4);
    const streak = async () => (await db.query<{ s: Streak }>(`select user_streak($1) as s`, [U1])).rows[0].s;
    const done = (daysAgo: number) =>
      db.query(`insert into daily_completions (user_id, day, category_id)
                select $1, utc_today() - $2::int, id from categories where slug = 'films'`, [U1, daysAgo]);

    expect(await streak()).toEqual({ current: 0, best: 0, today_done: false });
    for (const n of [10, 9, 8, 7, 3, 2, 1]) await done(n);
    expect(await streak()).toEqual({ current: 3, best: 4, today_done: false });
    await done(0);
    expect(await streak()).toEqual({ current: 4, best: 4, today_done: true });
    await db.exec(`delete from daily_completions where day >= utc_today() - 1`);
    expect(await streak()).toEqual({ current: 0, best: 4, today_done: false });
  });
});

describe('rank movement (snapshots)', () => {
  test('the first vote of the day saves the ranks; item_rankings compares with the latest earlier day', async () => {
    const db = await setup(6);
    await db.exec(`update settings set value = 1 where key = 'rank_min_matches_global'`);
    type R = { id: string; rank: number | null; prev_rank: number | null; prev_day: string | null };
    const ranking = async () =>
      (await db.query<R>(`select id, rank, prev_rank, prev_day::text from item_rankings where category_slug = 'films' order by id`)).rows;
    const voteOnce = async (user: string) => {
      const m = await asUser(db, user, async (tx) =>
        (await tx.query<{ m: { matchup_id: string; items: { id: string }[] } }>(`select get_matchup('films') as m`)).rows[0].m);
      await asUser(db, user, (tx) => tx.query('select vote($1, $2)', [m.matchup_id, m.items[0].id]));
    };

    await voteOnce(U1);
    // today's snapshot was taken before the vote: nothing ranked yet then
    expect((await db.query(`select * from rank_snapshot_days`)).rows).toHaveLength(1);
    expect((await db.query(`select * from rank_snapshots`)).rows).toHaveLength(0);
    expect((await ranking()).every((r) => r.prev_day === null)).toBe(true); // no earlier day yet

    // pretend today's snapshot was taken yesterday, then vote today
    const before = await ranking();
    await db.exec(`update rank_snapshot_days set day = utc_today() - 1`);
    await db.exec(`insert into rank_snapshots (day, category_id, item_id, rank)
                   select utc_today() - 1, category_id, id, rank from item_rankings where category_slug = 'films' and rank is not null`);
    await voteOnce(U2);
    await voteOnce(U1);
    const after = await ranking();
    for (const r of after) {
      const b = before.find((x) => x.id === r.id)!;
      expect(r.prev_rank).toBe(b.rank);
      expect(r.prev_day).not.toBeNull();
    }
    // one snapshot per day, even after several votes
    expect((await db.query(`select day::text from rank_snapshot_days order by day`)).rows).toHaveLength(2);
  });

  test('snapshots older than 8 days are pruned', async () => {
    const db = await setup(4);
    await db.exec(`insert into rank_snapshot_days (day, category_id) select utc_today() - 20, id from categories where slug = 'films';
                   insert into rank_snapshots (day, category_id, item_id, rank)
                   select utc_today() - 20, category_id, id, 1 from items limit 1;`);
    const m = await asUser(db, U1, async (tx) =>
      (await tx.query<{ m: { matchup_id: string; items: { id: string }[] } }>(`select get_matchup('films') as m`)).rows[0].m);
    await asUser(db, U1, (tx) => tx.query('select vote($1, $2)', [m.matchup_id, m.items[0].id]));
    expect((await db.query(`select 1 from rank_snapshots where day < utc_today() - 8`)).rows).toHaveLength(0);
    expect((await db.query(`select 1 from rank_snapshot_days where day < utc_today() - 8`)).rows).toHaveLength(0);
  });
});
