// Small app-wide notifications between the data layer and components (no polling, no global store).
import type { Coins, Streak } from './types';

const STREAK = 'eloanything:streak';
const COINS = 'eloanything:coins';
const MERGED = 'eloanything:merged';
const MERGED_KEY = 'eloanything.merged';

export function announceStreak(s: Streak) {
  window.dispatchEvent(new CustomEvent(STREAK, { detail: s }));
}

export function onStreak(fn: (s: Streak) => void): () => void {
  const h = (e: Event) => fn((e as CustomEvent<Streak>).detail);
  window.addEventListener(STREAK, h);
  return () => window.removeEventListener(STREAK, h);
}

/** New coin balance (after a vote). */
export function announceCoins(c: Coins | undefined) {
  if (c) window.dispatchEvent(new CustomEvent(COINS, { detail: c }));
}

export function onCoins(fn: (c: Coins) => void): () => void {
  const h = (e: Event) => fn((e as CustomEvent<Coins>).detail);
  window.addEventListener(COINS, h);
  return () => window.removeEventListener(COINS, h);
}

/** Guest votes were merged into the account (kept until a page shows it). */
export function announceMerge(votes: number) {
  sessionStorage.setItem(MERGED_KEY, String(votes));
  window.dispatchEvent(new CustomEvent(MERGED, { detail: votes }));
}

/** Calls fn with the merged vote count once (now if it already happened, or when it happens). */
export function onMerge(fn: (votes: number) => void): () => void {
  const take = () => {
    const v = sessionStorage.getItem(MERGED_KEY);
    if (v === null) return;
    sessionStorage.removeItem(MERGED_KEY);
    fn(Number(v));
  };
  take();
  window.addEventListener(MERGED, take);
  return () => window.removeEventListener(MERGED, take);
}
