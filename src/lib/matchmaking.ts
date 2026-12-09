// Keep in sync with public.get_matchup() in Server/supabase/migrations (latest version).

export const MATCH_RANGE = 100;
const JITTER = 3;

export interface Candidate {
  id: string;
  score: number;
  matches: number;
}

function byFewestMatches<T extends Candidate>(items: T[], rnd: () => number): T | undefined {
  return items
    .map((item) => ({ item, key: item.matches + rnd() * JITTER }))
    .sort((x, y) => x.key - y.key)[0]?.item;
}

/**
 * A: fewest matches first (newly added items get priority), with a little jitter.
 * B: within MATCH_RANGE ELO of A when possible, again preferring fewer matches;
 *    otherwise one of the 3 closest scores.
 */
export function pickPair<T extends Candidate>(eligible: T[], rnd: () => number = Math.random): [T, T] | null {
  const a = byFewestMatches(eligible, rnd);
  if (!a) return null;
  const others = eligible.filter((i) => i.id !== a.id);

  let b = byFewestMatches(
    others.filter((i) => Math.abs(i.score - a.score) <= MATCH_RANGE),
    rnd,
  );
  if (!b) {
    const nearest = [...others].sort((x, y) => Math.abs(x.score - a.score) - Math.abs(y.score - a.score)).slice(0, 3);
    b = nearest[Math.floor(rnd() * nearest.length)];
  }
  if (!b) return null;
  return rnd() < 0.5 ? [a, b] : [b, a];
}
