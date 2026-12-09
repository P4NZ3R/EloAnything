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
}

export interface Matchup {
  matchup_id: string;
  items: [Item, Item];
}

export interface VoteResult {
  winner_id: string;
  loser_id: string;
  delta: number;
  k: number;
  winner_score: number;
  loser_score: number;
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
