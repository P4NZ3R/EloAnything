// Keep in sync with public.elo_tier() in Server/supabase/migrations.

export type Tier = 'S' | 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

export const TIERS: { tier: Tier; below: number; label: string }[] = [
  { tier: 'S', below: 0.02, label: 'Top 2%' },
  { tier: 'A', below: 0.1, label: 'Top 10%' },
  { tier: 'B', below: 0.25, label: 'Top 25%' },
  { tier: 'C', below: 0.4, label: 'Top 40%' },
  { tier: 'D', below: 0.6, label: 'Top 60%' },
  { tier: 'E', below: 0.8, label: 'Top 80%' },
  { tier: 'F', below: Infinity, label: 'The rest' },
];

/**
 * Matches an item needs in a pool before it gets a rank and tier. The server reads these from
 * public.settings (rank_min_matches_global / _user / _group, the last per group member); these copies
 * are the defaults used by mock mode.
 */
export const RANK_MIN_MATCHES = { global: 10, mine: 3, group: 3 } as const;

/** rank is 1-based (ties share a rank); total = number of rated items. */
export function tierFor(rank: number, total: number): Tier {
  const above = (rank - 1) / total;
  return TIERS.find((t) => above < t.below)!.tier;
}
