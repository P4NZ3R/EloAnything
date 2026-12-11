import { describe, expect, it } from 'vitest';
import { ELO_K, eloDelta, expectedScore, INITIAL_SCORE } from './elo';

describe('elo', () => {
  it('uses one constant K and scale 200 (the gap counts twice as much as with 400)', () => {
    expect(ELO_K).toBe(24);
    const win = (w: number, l: number) => eloDelta({ score: w, matches: 0 }, { score: l, matches: 99 }).delta;
    expect(win(1000, 1000)).toBe(12);
    expect(win(1100, 1000)).toBe(6);
    expect(win(1000, 1100)).toBe(18);
    expect(win(1200, 1000)).toBe(2);
    expect(win(1000, 1200)).toBe(22);
    expect(win(1600, 1000)).toBe(1);
  });

  it('gives half of K between equal items', () => {
    expect(expectedScore(1000, 1000)).toBe(0.5);
    expect(eloDelta({ score: 1000, matches: 0 }, { score: 1000, matches: 0 }).delta).toBe(12);
  });

  it('rewards upsets more than expected wins', () => {
    const upset = eloDelta({ score: 900, matches: 50 }, { score: 1100, matches: 50 }).delta;
    const expected = eloDelta({ score: 1100, matches: 50 }, { score: 900, matches: 50 }).delta;
    expect(upset).toBeGreaterThan(expected);
    expect(expected).toBeGreaterThanOrEqual(1);
  });

  it('keeps total points = items * 1000 over many random votes (zero-sum)', () => {
    const items = Array.from({ length: 25 }, () => ({ score: INITIAL_SCORE, matches: 0 }));
    for (let n = 0; n < 20000; n++) {
      const a = Math.floor(Math.random() * items.length);
      let b = Math.floor(Math.random() * (items.length - 1));
      if (b >= a) b++;
      const { delta } = eloDelta(items[a], items[b]);
      items[a].score += delta;
      items[a].matches++;
      items[b].score -= delta;
      items[b].matches++;
      // new items join mid-way at 1000
      if (n % 2000 === 0) items.push({ score: INITIAL_SCORE, matches: 0 });
    }
    const total = items.reduce((s, i) => s + i.score, 0);
    expect(total).toBe(items.length * INITIAL_SCORE);
  });
});
