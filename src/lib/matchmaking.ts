// Keep in sync with public.get_matchup() in Server/supabase/migrations (latest version).
// Candidates: items not marked "not seen" and (with vote_seen_only = 1, the default) seen = ticked in a grid or voted;
// the caller filters them (see mockApi.getMatchup). With vote_seen_only = 0 seen ones come first.

import { RANK_MIN_MATCHES } from './tiers';

export const MATCH_RANGE = 100;
const JITTER = 3;

/** Order-independent key of a pair, e.g. for the set of pairs a user already voted. */
export const pairKey = (x: string, y: string) => (x < y ? `${x}|${y}` : `${y}|${x}`);

export interface Candidate {
  id: string;
  score: number;
  matches: number;
  /** ticked as seen in a grid, or voted */
  seen?: boolean;
}

/** Items the user marked as seen first, then unranked items, then fewest matches (with jitter). */
function priorityOrder<T extends Candidate>(items: T[], rnd: () => number, minMatches: number): T[] {
  return items
    .map((item) => ({
      item,
      unseen: item.seen ? 0 : 1,
      ranked: item.matches >= minMatches ? 1 : 0,
      key: item.matches + rnd() * JITTER,
    }))
    .sort((x, y) => x.unseen - y.unseen || x.ranked - y.ranked || x.key - y.key)
    .map((x) => x.item);
}

/**
 * A: items the user marked as seen first, then unranked items, then fewest matches (newly added items get priority), with a little jitter.
 * B: an item the user has not compared with A yet; within MATCH_RANGE ELO of A when possible (same ordering),
 *    otherwise one of the 3 closest scores. If A has no opponent left, the next A is tried.
 */
export function pickPair<T extends Candidate>(
  eligible: T[],
  rnd: () => number = Math.random,
  { voted = new Set<string>(), minMatches = RANK_MIN_MATCHES.global }: { voted?: Set<string>; minMatches?: number } = {},
): [T, T] | null {
  for (const a of priorityOrder(eligible, rnd, minMatches)) {
    const others = eligible.filter((i) => i.id !== a.id && !voted.has(pairKey(a.id, i.id)));
    let b = priorityOrder(
      others.filter((i) => Math.abs(i.score - a.score) <= MATCH_RANGE),
      rnd,
      minMatches,
    )[0];
    if (!b) {
      const nearest = [...others].sort((x, y) => Math.abs(x.score - a.score) - Math.abs(y.score - a.score)).slice(0, 3);
      b = nearest[Math.floor(rnd() * nearest.length)];
    }
    if (b) return rnd() < 0.5 ? [a, b] : [b, a];
  }
  return null;
}
