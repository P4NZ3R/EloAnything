import { describe, expect, it } from 'vitest';
import { MATCH_RANGE, pickPair } from './matchmaking';
import { tierFor } from './tiers';

describe('tiers', () => {
  it('splits 100 items into the agreed percentiles', () => {
    const tiers = Array.from({ length: 100 }, (_, i) => tierFor(i + 1, 100));
    const count = (t: string) => tiers.filter((x) => x === t).length;
    expect(count('S')).toBe(1);
    expect(count('A')).toBe(9);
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

  it('returns null with fewer than two items', () => {
    expect(pickPair([{ id: 'x', score: 1000, matches: 0 }])).toBeNull();
  });
});
