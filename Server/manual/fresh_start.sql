-- FRESH START: wipes ALL play data on every category. Cannot be undone.
-- Run by hand in the Supabase SQL editor (not a migration, never scheduled). Best right after a deploy.
--
-- Deleted: votes, duels (matchups, daily duels), every score (global, personal, groups), rank arrows, score history,
--          coins, vote-count offsets, streaks / daily completions, seen + not-seen answers, grids, reset log,
--          pending guest-merge tokens.
-- Kept:    accounts, display names, groups and their members, items, categories, settings, item requests.
-- Afterwards every item is at 1000, everyone has 0 coins and no streak, and the "which have you seen?" grid
-- shows up again on each person's next visit.

begin;

do $$
declare
  v_list text;
begin
  select string_agg(format('public.%I', t), ', ')
    into v_list
    from unnest(array[
      'votes', 'matchups', 'pool_scores', 'rank_snapshots', 'rank_snapshot_days', 'item_score_history',
      'daily_duels', 'daily_completions', 'coin_log', 'vote_offsets', 'user_seen', 'user_unseen',
      'category_setups', 'score_resets', 'guest_merge_tokens'
    ]) t
   where to_regclass('public.' || t) is not null;   -- tables a not-yet-applied migration adds are skipped
  execute 'truncate ' || v_list || ' restart identity';
end $$;

commit;

-- check: all zero
select (select count(*) from public.votes)       as votes,
       (select count(*) from public.pool_scores) as scores,
       (select count(*) from public.matchups)    as matchups;
