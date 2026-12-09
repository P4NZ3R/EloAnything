// Daily duels helpers. The server version lives in public.ensure_daily_duels() / public.user_streak()
// (Server/supabase/migrations); this copy is used by mock mode and tests.
import type { Streak } from './types';

export const DAILY_DUELS = 10;

/** Today's date in UTC (the daily set changes at midnight UTC), YYYY-MM-DD. */
export const utcToday = (now = new Date()) => now.toISOString().slice(0, 10);

/** Milliseconds until the next daily set. */
export function msUntilNextDay(now = new Date()): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return next - now.getTime();
}

const dayNumber = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / 86_400_000);

/** Streak from the UTC days with a completed daily set; alive while today or yesterday is done. */
export function streakFrom(days: string[], today = utcToday()): Streak {
  const nums = [...new Set(days.map(dayNumber))].sort((a, b) => a - b);
  const t = dayNumber(today);
  let best = 0;
  let run = 0;
  let current = 0;
  nums.forEach((n, i) => {
    run = i > 0 && n === nums[i - 1] + 1 ? run + 1 : 1;
    best = Math.max(best, run);
    if (n >= t - 1) current = run;
  });
  return { current, best, today_done: nums.includes(t) };
}

/** Deterministic string hash (FNV-1a), the mock's stand-in for md5 seeding. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** Pick 2*n items in seed order, sort them by score, pair neighbours (close duels). */
export function pickDailyPairs<T extends { id: string; score: number }>(
  items: T[],
  seed: string,
  n = DAILY_DUELS,
): [T, T][] {
  const picked = items
    .map((item) => ({ item, h: hash(seed + item.id) }))
    .sort((a, b) => a.h - b.h)
    .slice(0, 2 * n)
    .sort((a, b) => a.item.score - b.item.score || a.h - b.h)
    .map((x) => x.item);
  const pairs: [T, T][] = [];
  for (let i = 0; i + 1 < picked.length; i += 2) pairs.push([picked[i], picked[i + 1]]);
  return pairs;
}
