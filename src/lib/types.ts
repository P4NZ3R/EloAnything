import type { Category } from './categories';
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
  /** rank at the latest daily snapshot before today (global board only); null = not ranked then */
  prev_rank: number | null;
  /** day of that snapshot; null = no earlier snapshot (no arrows) */
  prev_day: string | null;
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
  /** what fellow group members picked on this pair (their latest vote) */
  group_picks?: { name: string; pick: string }[];
}

export interface VoteResult {
  winner_id: string;
  loser_id: string;
  delta: number;
  k: number;
  winner_score: number;
  loser_score: number;
  stats: VoteStats;
  /** coin balance after this vote (and after the daily set it may complete) */
  coins?: Coins;
}

export interface Coins {
  balance: number;
  /** the daily-set bonus was already earned today (Italian time) */
  daily_claimed: boolean;
  /** votes until the next vote bonus */
  votes_to_bonus: number;
  daily_amount: number;
  votes_amount: number;
  votes_step: number;
  /** coins for finishing a category's first "which have you seen?" grid */
  setup_amount: number;
  /** all votes ever (for the "save your account" nudge) */
  votes: number;
  guest: boolean;
  /** today's grid coins already paid */
  setup_claimed: boolean;
}

/** The "which have you seen?" grid: the daily one (up to 100 unanswered items) or a review of the answers. */
export interface Setup {
  mode: 'daily' | 'review';
  /** seen: pre-ticked (review only) */
  items: (ItemInfo & { seen?: boolean })[];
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
  /** day (Italian time), YYYY-MM-DD */
  day: string;
  duels: DailyDuel[];
  done: boolean;
  streak: Streak;
}

/** global = everyone's votes; mine = only the current user's votes; group:<id> = that group's members' votes. */
export type Board = 'global' | 'mine' | `group:${string}`;

export interface GroupMember {
  user_id: string;
  name: string;
  role: 'owner' | 'member';
  is_me: boolean;
}

export interface Group {
  id: string;
  name: string;
  invite_code: string;
  role: 'owner' | 'member';
  members: GroupMember[];
}

export interface BoardStats {
  score: number;
  matches: number;
  wins: number;
  rank: number | null;
  tier: Tier | null;
  min_matches: number;
}

export interface ItemPage extends ItemInfo {
  external_id: string | null;
  category_slug: string;
  active: boolean;
  global: BoardStats & { prev_rank: number | null; prev_day: string | null; ranked: number };
  /** null when you have not voted on it */
  mine: BoardStats | null;
  groups: (BoardStats & { group_id: string; name: string })[];
  /** global score at the start of each day (Italian time) (from the daily snapshot) */
  history: { day: string; score: number; matches: number }[];
}

/** One item on a personal board (yours or a friend's). */
export interface BoardItem extends ItemInfo {
  score: number;
  matches: number;
  wins: number;
  rank: number | null;
  tier: Tier | null;
}

export interface BoardPosition {
  score: number;
  matches: number;
  rank: number | null;
  tier: Tier | null;
}

/** A fellow group member's page, for one category. */
export interface FriendProfile {
  user_id: string;
  name: string;
  /** groups you share */
  groups: string[];
  /** matches an item needs on a personal board before it gets a rank */
  min_matches: number;
  /** duels you both voted (latest pick each): how many with the same winner */
  taste: { same: number; total: number };
  /** their personal board, best first */
  ranking: BoardItem[];
  /** items you both voted on, biggest disagreement first */
  common: (ItemInfo & { mine: BoardPosition; theirs: BoardPosition })[];
  /** items they rank high that you have not voted on or marked "not seen" */
  suggestions: BoardItem[];
}

export interface ItemRequestResult {
  status: 'added' | 'duplicate' | 'rejected';
  title?: string;
  subtitle?: string | null;
  category?: string;
  reason?: string;
}

export interface Account {
  isGuest: boolean;
  email: string | null;
  displayName: string | null;
}

export interface Api {
  readonly mode: 'supabase' | 'mock';
  /** Visible categories (public.categories), read once at start-up. */
  listCategories(): Promise<Category[]>;
  /** Today's grid in this category; null = done today or nothing left. more = "Show me 100 more" (any time). */
  getSetup(categorySlug: string, more?: boolean): Promise<Setup | null>;
  /** Answer of the grid: seen = ticked items, shown = all items it showed (the rest become not seen). */
  finishSetup(categorySlug: string, shown: string[], seen: string[], review?: boolean): Promise<Coins>;
  /** "Review what you've seen": the grid with the current answers pre-ticked. */
  reviewSetup(categorySlug: string): Promise<Setup>;
  getMatchup(categorySlug: string): Promise<Matchup>;
  vote(matchupId: string, winnerId: string): Promise<VoteResult>;
  getLeaderboard(categorySlug: string, board?: Board): Promise<RankedItem[]>;

  /** Today's shared duels (same for everyone, new set at midnight Italian time). */
  getDaily(categorySlug: string): Promise<DailySet>;
  voteDaily(categorySlug: string, slot: number, winnerId: string): Promise<{ vote: VoteResult; daily: DailySet }>;
  getStreak(): Promise<Streak>;
  /** Coin balance and progress; null before the first vote (no account yet). */
  getCoins(): Promise<Coins | null>;

  /** "Haven't seen it": never show this item to the current user again. */
  markUnseen(itemId: string): Promise<void>;
  listUnseen(categorySlug: string): Promise<ItemInfo[]>;
  restoreUnseen(itemId: string): Promise<void>;

  getAccount(): Promise<Account>;
  /** Guest -> keep progress by attaching an email (confirmation link is sent). */
  saveAccountWithEmail(email: string): Promise<void>;
  /** Log into an existing account on this device (magic link). */
  logInWithEmail(email: string): Promise<void>;
  /** Finish either of the two above with the code from the email ('save' = email change, 'login' = magic link). */
  verifyEmailCode(email: string, code: string, kind: 'save' | 'login'): Promise<void>;
  /** Error from a failed email link (expired, already used), once; null if none. */
  takeLinkError(): string | null;
  /** Name shown to your groups (2-24 characters). Returns the saved (trimmed) name. */
  setDisplayName(name: string): Promise<string>;
  /** Groups need an email account and a display name. */
  listGroups(): Promise<Group[]>;
  createGroup(name: string): Promise<void>;
  joinGroup(inviteCode: string): Promise<{ id: string; name: string }>;
  leaveGroup(groupId: string): Promise<void>;
  /** A fellow group member's ranking, items in common and suggestions for one category. */
  getFriendProfile(userId: string, categorySlug: string): Promise<FriendProfile>;
  /** Everything the item page shows; null if the item does not exist. */
  getItem(itemId: string): Promise<ItemPage | null>;
  /** Which of these Wikidata ids are already in the list. */
  existingItems(qids: string[]): Promise<string[]>;
  /** Ask the server to add a film / series (it re-checks Wikipedia itself). */
  requestItem(qid: string): Promise<ItemRequestResult>;
  /** Log out; a fresh guest account is created on the next action. */
  logOut(): Promise<void>;
}
