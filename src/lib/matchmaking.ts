// Keep in sync with public.get_matchup() / public.form_shift() in Server/supabase/migrations (latest version).
// Candidates: items not marked "not seen" and (with vote_seen_only = 1, the default) seen = ticked in a grid or voted;
// the caller filters them (see mockApi.getMatchup). With vote_seen_only = 0 seen ones come first.
// The server reads the constants from public.settings; these are the defaults.

import { RANK_MIN_MATCHES } from './tiers';

export const MATCH_RANGE = 100;
export const MATCH_FALLBACK = 3;
const JITTER = 3;
export const FORM_WINDOW = 20;
export const FORM_MIN_MATCHES = 5;
export const FORM_MAX_SHIFT = 150;

/** Order-independent key of a pair, e.g. for the set of pairs a user already voted. */
export const pairKey = (x: string, y: string) => (x < y ? `${x}|${y}` : `${y}|${x}`);

export interface Candidate {
  id: string;
  score: number;
  matches: number;
  /** ticked as seen in a grid, or voted */
  seen?: boolean;
  /** latest global results, newest last (true = won); only the last FORM_WINDOW count */
  recent?: boolean[];
}

/**
 * Where to look for A's opponent, relative to A's score: (win rate of the last FORM_WINDOW matches - 50%)
 * * 2 * FORM_MAX_SHIFT, 0 below FORM_MIN_MATCHES. 80% -> +90, 20% -> -90.
 */
export function formShift(recent: boolean[] = []): number {
  const last = recent.slice(-FORM_WINDOW);
  if (last.length < FORM_MIN_MATCHES) return 0;
  const rate = last.filter(Boolean).length / last.length;
  return Math.round((rate - 0.5) * 2 * FORM_MAX_SHIFT);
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
 * B: an item the user has not compared with A yet, around target = A's score + formShift(A): within MATCH_RANGE of the
 *    target when possible (same ordering), otherwise one of the MATCH_FALLBACK closest to it. No opponent left: next A.
 */
export function pickPair<T extends Candidate>(
  eligible: T[],
  rnd: () => number = Math.random,
  { voted = new Set<string>(), minMatches = RANK_MIN_MATCHES.global }: { voted?: Set<string>; minMatches?: number } = {},
): [T, T] | null {
  for (const a of priorityOrder(eligible, rnd, minMatches)) {
    const target = a.score + formShift(a.recent);
    const others = eligible.filter((i) => i.id !== a.id && !voted.has(pairKey(a.id, i.id)));
    let b = priorityOrder(
      others.filter((i) => Math.abs(i.score - target) <= MATCH_RANGE),
      rnd,
      minMatches,
    )[0];
    if (!b) {
      const nearest = [...others]
        .sort((x, y) => Math.abs(x.score - target) - Math.abs(y.score - target))
        .slice(0, MATCH_FALLBACK);
      b = nearest[Math.floor(rnd() * nearest.length)];
    }
    if (b) return rnd() < 0.5 ? [a, b] : [b, a];
  }
  return null;
}
