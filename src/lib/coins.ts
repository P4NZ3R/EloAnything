// Coin rules (defaults of the coins_* settings). Mirror of coin_state() / recompute_coins() in SQL,
// used by mock mode and tests: keep in sync.
export const COINS_DAILY = 100;
export const COINS_PER_VOTES = 5;
export const COINS_VOTES_STEP = 10;
export const COINS_SETUP = 50;

/** Coins earned with this many votes (all categories), UTC days with a completed daily set and finished grids. */
export function coinsEarned(votes: number, dailyDays: number, setups = 0): number {
  return dailyDays * COINS_DAILY + Math.floor(votes / COINS_VOTES_STEP) * COINS_PER_VOTES + setups * COINS_SETUP;
}
