import type { Tier } from './tiers';

/** What an item is, without a score (scores belong to a leaderboard). */
export interface ItemInfo {
  id: string;
  title: string;
  subtitle: string | null;
  image_url: string | null;
}

export interface Item extends ItemInfo {
  score: number;
  matches: number;
}

export interface RankedItem extends Item {
  wins: number;
  /** null while the item has no matches yet */
  rank: number | null;
  tier: Tier | null;
  /** matches needed in this leaderboard before an item gets a rank */
  min_matches: number;
}

export interface Matchup {
  matchup_id: string;
  items: [Item, Item];
}

export interface ItemTotals {
  matches: number;
  wins: number;
}

/** How everyone voted on this exact pair (since the last reset) and both items' global totals, after the vote. */
export interface VoteStats {
  pair_votes: number;
  pair_winner_votes: number;
  winner: ItemTotals;
  loser: ItemTotals;
}

export interface VoteResult {
  winner_id: string;
  loser_id: string;
  delta: number;
  k: number;
  winner_score: number;
  loser_score: number;
  stats: VoteStats;
}

export interface Streak {
  current: number;
  best: number;
  today_done: boolean;
}

export interface DailyDuel {
  slot: number;
  items: [Item, Item];
  /** skipped = you marked one of the two as not seen */
  status: 'pending' | 'voted' | 'skipped';
  my_pick: string | null;
  /** only once you voted it (no spoilers) */
  stats: VoteStats | null;
}

export interface DailySet {
  /** UTC day, YYYY-MM-DD */
  day: string;
  duels: DailyDuel[];
  done: boolean;
  streak: Streak;
}

/** global = everyone's votes; mine = only the current user's votes. */
export type Board = 'global' | 'mine';

export interface Account {
  isGuest: boolean;
  email: string | null;
}

export interface Api {
  readonly mode: 'supabase' | 'mock';
  getMatchup(categorySlug: string): Promise<Matchup>;
  vote(matchupId: string, winnerId: string): Promise<VoteResult>;
  getLeaderboard(categorySlug: string, board?: Board): Promise<RankedItem[]>;

  /** Today's shared duels (same for everyone, new set at midnight UTC). */
  getDaily(categorySlug: string): Promise<DailySet>;
  voteDaily(categorySlug: string, slot: number, winnerId: string): Promise<{ vote: VoteResult; daily: DailySet }>;
  getStreak(): Promise<Streak>;

  /** "Haven't seen it": never show this item to the current user again. */
  markUnseen(itemId: string): Promise<void>;
  listUnseen(categorySlug: string): Promise<ItemInfo[]>;
  restoreUnseen(itemId: string): Promise<void>;

  getAccount(): Promise<Account>;
  /** Guest -> keep progress by attaching an email (confirmation link is sent). */
  saveAccountWithEmail(email: string): Promise<void>;
  /** Log into an existing account on this device (magic link). */
  logInWithEmail(email: string): Promise<void>;
  /** Log out; a fresh guest account is created on the next action. */
  logOut(): Promise<void>;
}
