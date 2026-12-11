import { describe, expect, it } from 'vitest';
import { formShift, MATCH_RANGE, pairKey, pickPair } from './matchmaking';
import { tierFor } from './tiers';
import { pickDailyPairs, streakFrom } from './daily';
import { KIND_CASES } from './kindCases';
import { kindFromDescription } from './wikiSearch';

describe('tiers', () => {
  it('splits 100 items into the agreed percentiles', () => {
    const tiers = Array.from({ length: 100 }, (_, i) => tierFor(i + 1, 100));
    const count = (t: string) => tiers.filter((x) => x === t).length;
    expect(count('S')).toBe(2);
    expect(count('A')).toBe(8);
    expect(count('B')).toBe(15);
    expect(count('C')).toBe(15);
    expect(count('D')).toBe(20);
    expect(count('E')).toBe(20);
    expect(count('F')).toBe(20);
  });

  it('always puts the #1 item in S, even with few items', () => {
    expect(tierFor(1, 3)).toBe('S');
    expect(tierFor(3, 3)).toBe('E');
  });
});

describe('matchmaking', () => {
  const items = [
    { id: 'new', score: 1000, matches: 0 },
    { id: 'near', score: 1080, matches: 40 },
    { id: 'far', score: 1400, matches: 40 },
    { id: 'old', score: 1010, matches: 90 },
  ];

  it('prioritises the item with fewest matches', () => {
    for (let n = 0; n < 50; n++) {
      const pair = pickPair(items)!;
      expect(pair.map((i) => i.id)).toContain('new');
    }
  });

  it('pairs within 100 ELO when possible', () => {
    for (let n = 0; n < 50; n++) {
      const [a, b] = pickPair(items)!;
      expect(Math.abs(a.score - b.score)).toBeLessThanOrEqual(MATCH_RANGE);
    }
  });

  it('falls back to the closest item when nothing is within range', () => {
    const pair = pickPair([
      { id: 'x', score: 1000, matches: 0 },
      { id: 'y', score: 1500, matches: 5 },
    ])!;
    expect(pair.map((i) => i.id).sort()).toEqual(['x', 'y']);
  });

  it('shifts the target by recent form: 80% of the last 20 -> +90, too few matches -> 0', () => {
    const results = (wins: number, total: number) => Array.from({ length: total }, (_, i) => i < wins);
    expect(formShift(results(16, 20))).toBe(90);
    expect(formShift(results(4, 20))).toBe(-90);
    expect(formShift(results(10, 20))).toBe(0);
    expect(formShift(results(4, 4))).toBe(0);
    expect(formShift([...results(0, 30), ...results(20, 20)])).toBe(150); // only the last 20 count
  });

  it('pairs an item on a winning run with higher items, a losing run with lower ones', () => {
    const field = [
      { id: 'low', score: 850, matches: 40 },
      { id: 'mid', score: 1000, matches: 40 },
      { id: 'high', score: 1150, matches: 40 },
    ];
    const hot = { id: 'x', score: 1000, matches: 0, recent: Array.from({ length: 20 }, (_, i) => i < 18) };
    const cold = { ...hot, recent: hot.recent.map((w) => !w) };
    for (let n = 0; n < 30; n++) {
      expect(pickPair([hot, ...field])!.map((i) => i.id).sort()).toEqual(['high', 'x']);
      expect(pickPair([cold, ...field])!.map((i) => i.id).sort()).toEqual(['low', 'x']);
    }
  });

  it('returns null with fewer than two items', () => {
    expect(pickPair([{ id: 'x', score: 1000, matches: 0 }])).toBeNull();
  });
});

describe('matchmaking rules (threshold, no repeated pairs)', () => {
  it('puts unranked items first even when a ranked one has fewer matches in range', () => {
    const items = [
      { id: 'ranked', score: 1000, matches: 10 },
      { id: 'unranked', score: 1000, matches: 9 },
      { id: 'other', score: 1000, matches: 30 },
    ];
    for (let n = 0; n < 30; n++) expect(pickPair(items, Math.random, { minMatches: 10 })!.map((i) => i.id)).toContain('unranked');
  });

  it('never returns a pair already voted, and moves on to the next A', () => {
    const items = [
      { id: 'a', score: 1000, matches: 0 },
      { id: 'b', score: 1000, matches: 5 },
      { id: 'c', score: 1000, matches: 6 },
    ];
    const voted = new Set([pairKey('a', 'b'), pairKey('a', 'c')]);
    for (let n = 0; n < 30; n++) expect(pickPair(items, Math.random, { voted })!.map((i) => i.id).sort()).toEqual(['b', 'c']);
    voted.add(pairKey('c', 'b'));
    expect(pickPair(items, Math.random, { voted })).toBeNull();
  });
});

describe('daily helpers (mirror of user_streak / ensure_daily_duels)', () => {
  it('streak: consecutive days, alive until today is over, keeps the best', () => {
    const days = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08'];
    expect(streakFrom(days, '2026-12-09')).toEqual({ current: 2, best: 4, today_done: false });
    expect(streakFrom([...days, '2026-12-09'], '2026-12-09')).toEqual({ current: 3, best: 4, today_done: true });
    expect(streakFrom(days, '2026-12-10')).toEqual({ current: 0, best: 4, today_done: false });
  });

  it('daily pairs: 10 deterministic pairs of 20 different items, neighbours by score', () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ id: `i${i}`, score: 1000 + i * 7 }));
    const pairs = pickDailyPairs(items, '2026-12-09films');
    expect(pairs).toHaveLength(10);
    expect(new Set(pairs.flat().map((i) => i.id)).size).toBe(20);
    expect(pickDailyPairs(items, '2026-12-09films')).toEqual(pairs);
    expect(pickDailyPairs(items, '2026-12-10films')).not.toEqual(pairs);
    for (const [a, b] of pairs) expect(a.score).toBeLessThanOrEqual(b.score);
  });
});

describe('wiki kind (mirror of public.wiki_kind / scripts kindFromDescription)', () => {
  it('classifies descriptions like the server', () => {
    for (const [desc, kind] of KIND_CASES) expect(kindFromDescription(desc), desc).toBe(kind);
  });
});
