import { createClient } from '@supabase/supabase-js';
import type { Api, ItemInfo, Matchup, RankedItem, VoteResult } from './types';

export function createSupabaseApi(url: string, anonKey: string): Api {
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

  return {
    mode: 'supabase',

    async getMatchup(categorySlug) {
      await ensureUser();
      const { data, error } = await db.rpc('get_matchup', { p_category_slug: categorySlug });
      if (error) throw new Error(error.message);
      return data as Matchup;
    },

    async vote(matchupId, winnerId) {
      await ensureUser();
      const { data, error } = await db.rpc('vote', { p_matchup_id: matchupId, p_winner_id: winnerId });
      if (error) throw new Error(error.message);
      return data as VoteResult;
    },

    async getLeaderboard(categorySlug, board = 'global') {
      if (board === 'mine') await ensureUser();
      const { data, error } = await db
        .from(board === 'mine' ? 'my_item_rankings' : 'item_rankings')
        .select('id, title, subtitle, image_url, score, matches, wins, rank, tier')
        .eq('category_slug', categorySlug)
        .order('score', { ascending: false })
        .order('title', { ascending: true })
        .limit(1000);
      if (error) throw new Error(error.message);
      return (data ?? []) as RankedItem[];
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
        .select('created_at, items!inner(id, title, subtitle, image_url, categories!inner(slug))')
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
      await ensureUser();
      const { data } = await db.auth.getUser();
      return { isGuest: data.user?.is_anonymous ?? true, email: data.user?.email ?? null };
    },

    async saveAccountWithEmail(email) {
      await ensureUser();
      const { error } = await db.auth.updateUser({ email }, { emailRedirectTo: redirectTo() });
      if (error) throw new Error(error.message);
    },

    async logInWithEmail(email) {
      const { error } = await db.auth.signInWithOtp({
        email,
        options: { shouldCreateUser: false, emailRedirectTo: redirectTo() },
      });
      if (error) throw new Error(error.message);
    },

    async logOut() {
      await db.auth.signOut();
      pending = null;
    },
  };
}
