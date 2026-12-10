// Coins (migration 20261210000002).
import { beforeEach, describe, expect, test } from 'vitest';
import { coinsEarned } from '../../src/lib/coins';
import { asUser, createDb, type Db } from './db';

const ACCOUNT = '00000000-0000-0000-0000-0000000000c1';
const GUEST = '00000000-0000-0000-0000-0000000000c2';

interface Coins { balance: number; daily_claimed: boolean; votes_to_bonus: number; daily_amount: number; votes_amount: number; votes_step: number }
interface Duel { slot: number; items: { id: string }[] }

async function setup() {
  const db = await createDb();
  await db.exec(`insert into auth.users (id, is_anonymous) values ('${ACCOUNT}', false), ('${GUEST}', true);`);
  for (const slug of ['films', 'series']) {
    const rows = Array.from({ length: 30 }, (_, i) => `('${slug} ${i}', '${slug}${i}')`).join(',');
    await db.exec(`insert into items (category_id, title, external_id)
                   select (select id from categories where slug = '${slug}'), t, e from (values ${rows}) v(t, e);`);
  }
  return db;
}

async function vote(db: Db, user: string, n: number) {
  let coins: Coins | null = null;
  for (let i = 0; i < n; i++) {
    coins = await asUser(db, user, async (tx) => {
      const m = (await tx.query<{ m: { matchup_id: string; items: { id: string }[] } }>(`select get_matchup('films') as m`)).rows[0].m;
      return (await tx.query<{ r: { coins: Coins } }>('select vote($1, $2) as r', [m.matchup_id, m.items[0].id])).rows[0].r.coins;
    });
  }
  return coins!;
}

async function finishDaily(db: Db, user: string, slug: string) {
  const duels = await asUser(db, user, async (tx) =>
    (await tx.query<{ d: { duels: Duel[] } }>('select get_daily($1) as d', [slug])).rows[0].d.duels);
  let coins: Coins | null = null;
  for (const d of duels) {
    coins = await asUser(db, user, async (tx) =>
      (await tx.query<{ r: { vote: { coins: Coins } } }>('select vote_daily($1, $2, $3) as r', [slug, d.slot, d.items[0].id])).rows[0].r.vote.coins);
  }
  return coins!;
}

const myCoins = (db: Db, user: string) =>
  asUser(db, user, async (tx) => (await tx.query<{ c: Coins }>('select my_coins() as c')).rows[0].c);

describe('coins', () => {
  let db: Db;
  beforeEach(async () => {
    db = await setup();
  });

  test('+5 every 10 votes, returned with each vote', async () => {
    expect(await vote(db, ACCOUNT, 9)).toMatchObject({ balance: 0, votes_to_bonus: 1 });
    expect(await vote(db, ACCOUNT, 1)).toMatchObject({ balance: 5, votes_to_bonus: 10 });
    expect(await vote(db, ACCOUNT, 10)).toMatchObject({ balance: 10 });
    expect(await myCoins(db, ACCOUNT)).toMatchObject({ balance: 10, daily_claimed: false, daily_amount: 100, votes_amount: 5, votes_step: 10 });
  });

  test('+100 for the first daily set of the day, not again for a second category', async () => {
    const afterFilms = await finishDaily(db, ACCOUNT, 'films');
    // 10 daily votes also make the first vote bonus
    expect(afterFilms).toMatchObject({ balance: 105, daily_claimed: true });
    const afterSeries = await finishDaily(db, ACCOUNT, 'series');
    expect(afterSeries).toMatchObject({ balance: 110, daily_claimed: true });
    expect((await db.query(`select reason, count(*)::int as n from coin_log group by reason order by reason`)).rows)
      .toEqual([{ reason: 'daily', n: 1 }, { reason: 'votes', n: 2 }]);
  });

  test('a guest merge moves the coins: rebuilt from the merged votes and daily sets', async () => {
    await vote(db, ACCOUNT, 6);
    await finishDaily(db, GUEST, 'films'); // 10 votes + daily
    await vote(db, GUEST, 3);
    expect((await myCoins(db, GUEST)).balance).toBe(105);
    const token = await asUser(db, GUEST, async (tx) => (await tx.query<{ t: string }>('select create_merge_token() as t')).rows[0].t);
    await asUser(db, ACCOUNT, (tx) => tx.query('select merge_guest($1)', [token]));
    // 19 votes -> one bonus, plus the guest's daily set
    expect(await myCoins(db, ACCOUNT)).toMatchObject({ balance: 105, daily_claimed: true, votes_to_bonus: 1 });
    expect((await db.query('select 1 from coin_log where user_id = $1 and reason = $2', [GUEST, 'votes'])).rows).toHaveLength(0);
  });

  test('the TS mirror gives the same balance', () => {
    expect(coinsEarned(19, 1)).toBe(105);
    expect(coinsEarned(9, 0)).toBe(0);
    expect(coinsEarned(40, 3)).toBe(320);
  });

  test('clients cannot write coins', async () => {
    await expect(asUser(db, ACCOUNT, (tx) =>
      tx.query(`insert into coin_log (user_id, amount, reason, ref) values ('${ACCOUNT}', 1000, 'daily', 'x')`))).rejects.toThrow();
    await expect(asUser(db, ACCOUNT, (tx) => tx.query(`select recompute_coins('${ACCOUNT}')`))).rejects.toThrow();
  });
});
