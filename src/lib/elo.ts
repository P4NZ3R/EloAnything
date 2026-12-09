// Keep in sync with public.elo_item_k() + public.elo_apply() in Server/supabase/migrations.

export const INITIAL_SCORE = 1000;

/** Per-item K: items with few matches move faster. */
export function itemK(matches: number): number {
  if (matches < 10) return 48;
  if (matches < 30) return 32;
  return 16;
}

/** One K per match, shared by both items, so the exchange stays zero-sum. */
export function matchK(winnerMatches: number, loserMatches: number): number {
  return Math.round((itemK(winnerMatches) + itemK(loserMatches)) / 2);
}

/** Probability that the winner was expected to win. */
export function expectedScore(winnerScore: number, loserScore: number): number {
  return 1 / (1 + Math.pow(10, (loserScore - winnerScore) / 400));
}

export interface EloSide {
  score: number;
  matches: number;
}

/** Integer points moved from loser to winner (always >= 1). */
export function eloDelta(winner: EloSide, loser: EloSide): { k: number; delta: number } {
  const k = matchK(winner.matches, loser.matches);
  const delta = Math.max(1, Math.round(k * (1 - expectedScore(winner.score, loser.score))));
  return { k, delta };
}
