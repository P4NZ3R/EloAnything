import { createClient } from '@supabase/supabase-js';
import type { Category } from './categories';
import type { Api, Coins, Setup, DailySet, FriendProfile, Group, ItemInfo, ItemPage, ItemRequestResult, Matchup, RankedItem, Streak, VoteResult } from './types';
import { announceCoins, announceMerge } from './events';

/** A failed email link lands with #error_description=... in the URL: keep it to show on the Account page. */
function readLinkError(): string | null {
  const hash = new URLSearchParams(window.location.hash.slice(1));
  const message = hash.get('error_description');
  if (!message) return null;
  return hash.get('error_code') === 'otp_expired'
    ? 'That email link has expired or was already used. Ask for a new one, or type the code from the email.'
    : message;
}

export function createSupabaseApi(url: string, anonKey: string): Api {
  let linkError = readLinkError();
  const db = createClient(url, anonKey);

  // Every visitor gets a (guest) session before touching user data.
  let pending: Promise<string> | null = null;
  function ensureUser(): Promise<string> {
    pending ??= (async () => {
      const { data } = await db.auth.getSession();
      if (data.session) return data.session.user.id;
      const { data: anon, error } = await db.auth.signInAnonymously();
      if (error || !anon.user) throw new Error(error?.message ?? 'Could not start a guest session');
      return anon.user.id;
    })().catch((e) => {
      pending = null;
      throw e;
    });
    return pending;
  }

  const redirectTo = () => `${window.location.origin}/account`;

  // Guest -> existing account: logInWithEmail() keeps a merge token from the guest session; once the magic link
  // signs into the account, the guest's votes are moved over (public.merge_guest).
  const MERGE_KEY = 'eloanything.mergeToken';
  let merging = false;
  db.auth.onAuthStateChange((_event, session) => {
    const token = localStorage.getItem(MERGE_KEY);
    if (!token || !session || session.user.is_anonymous || merging) return;
    merging = true;
    // outside the auth callback (supabase-js must not be awaited inside it)
    setTimeout(async () => {
      const { data, error } = await db.rpc('merge_guest', { p_token: token });
      merging = false;
      if (error) return; // keep the token: retried on the next sign-in event
      localStorage.removeItem(MERGE_KEY);
      announceMerge((data as { merged_votes: number }).merged_votes);
    }, 0);
  });

  return {
    mode: 'supabase',

    async getMatchup(categorySlug) {
      await ensureUser();
      const { data, error } = await db.rpc('get_matchup', { p_category_slug: categorySlug });
      if (error) throw new Error(error.message);
      return data as Matchup;
    },

    async listCategories() {
      const { data, error } = await db
        .from('categories')
        .select('id, slug, name, question, seen_word, parent_id, is_container')
        .order('sort_order');
      if (error) throw new Error(error.message);
      const slugOf = new Map((data ?? []).map((c) => [c.id as string, c.slug as string]));
      return (data ?? []).map(
        (c): Category => ({
          slug: c.slug,
          name: c.name,
          question: c.question,
          seenWord: c.seen_word,
          parent: c.parent_id ? slugOf.get(c.parent_id) : undefined,
          container: c.is_container || undefined,
        }),
      );
    },

    async getSetup(categorySlug, more = false) {
      await ensureUser();
      const { data, error } = await db.rpc('get_setup', { p_category_slug: categorySlug, p_more: more });
      if (error) throw new Error(error.message);
      return (data ?? null) as Setup | null;
    },

    async reviewSetup(categorySlug) {
      await ensureUser();
      const { data, error } = await db.rpc('review_setup', { p_category_slug: categorySlug });
      if (error) throw new Error(error.message);
      return data as Setup;
    },

    async finishSetup(categorySlug, shown, seen, review = false) {
      await ensureUser();
      const { data, error } = await db.rpc('finish_setup', {
        p_category_slug: categorySlug,
        p_shown: shown,
        p_seen: seen,
        p_review: review,
      });
      if (error) throw new Error(error.message);
      announceCoins(data as Coins);
      return data as Coins;
    },

    async vote(matchupId, winnerId) {
      await ensureUser();
      const { data, error } = await db.rpc('vote', { p_matchup_id: matchupId, p_winner_id: winnerId });
      if (error) throw new Error(error.message);
      announceCoins((data as VoteResult).coins);
      return data as VoteResult;
    },

    async getLeaderboard(categorySlug, board = 'global') {
      if (board !== 'global') await ensureUser();
      const groupId = board.startsWith('group:') ? board.slice(6) : null;
      let query = db
        .from(groupId ? 'group_item_rankings' : board === 'mine' ? 'my_item_rankings' : 'item_rankings')
        .select('id, title, subtitle, image_url, score, matches, wins, rank, tier, min_matches, prev_rank, prev_day')
        .eq('category_slug', categorySlug);
      if (groupId) query = query.eq('group_id', groupId);
      const { data, error } = await query
        .order('score', { ascending: false })
        .order('title', { ascending: true })
        .limit(1000);
      if (error) throw new Error(error.message);
      return (data ?? []) as RankedItem[];
    },

    async getDaily(categorySlug) {
      await ensureUser();
      const { data, error } = await db.rpc('get_daily', { p_category_slug: categorySlug });
      if (error) throw new Error(error.message);
      return data as DailySet;
    },

    async voteDaily(categorySlug, slot, winnerId) {
      await ensureUser();
      const { data, error } = await db.rpc('vote_daily', {
        p_category_slug: categorySlug,
        p_slot: slot,
        p_winner_id: winnerId,
      });
      if (error) throw new Error(error.message);
      announceCoins((data as { vote: VoteResult }).vote.coins);
      return data as { vote: VoteResult; daily: DailySet };
    },

    async getStreak() {
      // no session yet = never voted: don't create a guest account just to show the badge
      const { data: session } = await db.auth.getSession();
      if (!session.session) return { current: 0, best: 0, today_done: false };
      const { data, error } = await db.rpc('my_streak');
      if (error) throw new Error(error.message);
      return data as Streak;
    },

    async getCoins() {
      const { data: session } = await db.auth.getSession();
      if (!session.session) return null;
      const { data, error } = await db.rpc('my_coins');
      if (error) throw new Error(error.message);
      return data as Coins | null;
    },

    async markUnseen(itemId) {
      const userId = await ensureUser();
      const { error } = await db
        .from('user_unseen')
        .upsert({ user_id: userId, item_id: itemId }, { ignoreDuplicates: true });
      if (error) throw new Error(error.message);
    },

    async listUnseen(categorySlug) {
      await ensureUser();
      const { data, error } = await db
        .from('user_unseen')
        .select('created_at, items!inner(id, title, subtitle, image_url, categories!items_category_id_fkey!inner(slug))')
        .eq('items.categories.slug', categorySlug)
        .order('created_at', { ascending: false });
      if (error) throw new Error(error.message);
      return (data ?? []).map((row) => {
        const { categories: _c, ...item } = row.items as unknown as ItemInfo & { categories: unknown };
        return item;
      });
    },

    async restoreUnseen(itemId) {
      const userId = await ensureUser();
      const { error } = await db.from('user_unseen').delete().eq('user_id', userId).eq('item_id', itemId);
      if (error) throw new Error(error.message);
    },

    async getAccount() {
      const userId = await ensureUser();
      const [{ data }, profile] = await Promise.all([
        db.auth.getUser(),
        db.from('profiles').select('display_name').eq('user_id', userId).maybeSingle(),
      ]);
      return {
        isGuest: data.user?.is_anonymous ?? true,
        email: data.user?.email ?? null,
        displayName: (profile.data?.display_name as string | undefined) ?? null,
      };
    },

    async setDisplayName(name) {
      await ensureUser();
      const { data, error } = await db.rpc('set_display_name', { p_name: name });
      if (error) throw new Error(error.message);
      return data as string;
    },

    async saveAccountWithEmail(email) {
      await ensureUser();
      const { error } = await db.auth.updateUser({ email }, { emailRedirectTo: redirectTo() });
      if (error) throw new Error(error.message);
    },

    async logInWithEmail(email) {
      const { data } = await db.auth.getSession();
      if (data.session?.user.is_anonymous) {
        const { data: token } = await db.rpc('create_merge_token');
        if (token) localStorage.setItem(MERGE_KEY, token as string);
      }
      const { error } = await db.auth.signInWithOtp({
        email,
        options: { shouldCreateUser: false, emailRedirectTo: redirectTo() },
      });
      if (error) throw new Error(error.message);
    },

    async verifyEmailCode(email, code, kind) {
      const { error } = await db.auth.verifyOtp({
        email,
        token: code.replace(/\s+/g, ''),
        type: kind === 'login' ? 'email' : 'email_change',
      });
      if (error) throw new Error(error.message);
    },

    takeLinkError() {
      const e = linkError;
      linkError = null;
      return e;
    },

    async listGroups() {
      const { data: session } = await db.auth.getSession();
      if (!session.session) return [];
      const { data, error } = await db.rpc('my_groups');
      if (error) throw new Error(error.message);
      return (data ?? []) as Group[];
    },

    async createGroup(name) {
      await ensureUser();
      const { error } = await db.rpc('create_group', { p_name: name });
      if (error) throw new Error(error.message);
    },

    async joinGroup(inviteCode) {
      await ensureUser();
      const { data, error } = await db.rpc('join_group', { p_code: inviteCode });
      if (error) throw new Error(error.message);
      return data as { id: string; name: string };
    },

    async leaveGroup(groupId) {
      await ensureUser();
      const { error } = await db.rpc('leave_group', { p_group: groupId });
      if (error) throw new Error(error.message);
    },

    async getFriendProfile(userId, categorySlug) {
      await ensureUser();
      const { data, error } = await db.rpc('friend_profile', { p_friend: userId, p_category: categorySlug });
      if (error) throw new Error(error.message);
      return data as FriendProfile;
    },

    async getItem(itemId) {
      if (!/^[0-9a-f-]{36}$/i.test(itemId)) return null;
      const { data, error } = await db.rpc('item_page', { p_item: itemId });
      if (error) throw new Error(error.message);
      return (data ?? null) as ItemPage | null;
    },

    async existingItems(qids) {
      if (qids.length === 0) return [];
      const { data, error } = await db.from('items').select('external_id').in('external_id', qids);
      if (error) throw new Error(error.message);
      return (data ?? []).map((r) => r.external_id as string);
    },

    async requestItem(qid) {
      await ensureUser();
      const { data, error } = await db.rpc('request_item', { p_qid: qid });
      if (error) throw new Error(error.message);
      return data as ItemRequestResult;
    },

    async logOut() {
      await db.auth.signOut();
      pending = null;
    },
  };
}
