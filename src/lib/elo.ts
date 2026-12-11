// Keep in sync with public.elo_apply() in Server/supabase/migrations (latest version).
// The server reads K and the scale from public.settings (elo_k, elo_scale); these are the defaults.

export const INITIAL_SCORE = 1000;
export const ELO_K = 24;
export const ELO_SCALE = 200;

/** Probability that the winner was expected to win. */
export function expectedScore(winnerScore: number, loserScore: number, scale = ELO_SCALE): number {
  return 1 / (1 + Math.pow(10, (loserScore - winnerScore) / scale));
}

export interface EloSide {
  score: number;
  matches: number;
}

/** Integer points moved from loser to winner (always >= 1). One K for every match keeps it zero-sum. */
export function eloDelta(
  winner: EloSide,
  loser: EloSide,
  { k = ELO_K, scale = ELO_SCALE }: { k?: number; scale?: number } = {},
): { k: number; delta: number } {
  const delta = Math.max(1, Math.round(k * (1 - expectedScore(winner.score, loser.score, scale))));
  return { k, delta };
}
