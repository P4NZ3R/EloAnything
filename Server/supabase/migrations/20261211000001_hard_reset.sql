-- Hard reset (decided 2026-12-11): reset_scores(slug) now DELETES the category's votes and starts it from zero.
-- Still run by hand in the Supabase SQL editor only, never scheduled:  select public.reset_scores('films');
--
-- What it does, for that category only:
--   * every item a user voted becomes "seen" (user_seen), so nobody has to mark it again in the grid;
--   * each user's number of deleted votes is kept in vote_offsets, so the "+5 every 10 votes" coins go on from the
--     same count (coins already earned are kept; nothing is paid twice);
--   * deletes its votes, matchups, pool scores (global, personal, group), rank snapshots (arrows) and score history;
--   * adds a score_resets row (when it happened). Pairs voted before can be voted again.
-- Kept: coins, daily completions and streaks, user_seen / user_unseen, items, other categories.

create table public.vote_offsets (
  user_id uuid primary key references auth.users (id) on delete cascade,
  removed bigint not null default 0
);
alter table public.vote_offsets enable row level security;
revoke all on public.vote_offsets from anon, authenticated;

-- every vote a user ever cast, including the ones deleted by hard resets
create or replace function public.votes_ever(p_user uuid)
returns bigint language sql stable set search_path = public as $$
  select (select count(*) from votes where user_id = p_user)
       + coalesce((select removed from vote_offsets where user_id = p_user), 0)
$$;

create or replace function public.award_vote_coins()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_step integer := setting('coins_votes_step');
  v_n    bigint;
begin
  if new.user_id is null then
    return null;
  end if;
  v_n := votes_ever(new.user_id);
  if v_step > 0 and v_n % v_step = 0 then
    insert into coin_log (user_id, amount, reason, ref)
    values (new.user_id, setting('coins_per_votes'), 'votes', (v_n / v_step)::text)
    on conflict do nothing;
  end if;
  return null;
end $$;

-- Rebuild a user's earned coins from their daily completions and every vote they cast (deleted ones included).
create or replace function public.recompute_coins(p_user uuid)
returns void language plpgsql set search_path = public as $$
declare
  v_step integer := setting('coins_votes_step');
  v_off  bigint := coalesce((select removed from vote_offsets where user_id = p_user), 0);
begin
  delete from coin_log where user_id = p_user and reason in ('daily', 'votes');
  insert into coin_log (user_id, amount, reason, ref, created_at)
  select p_user, setting('coins_daily'), 'daily', day::text, min(completed_at)
    from daily_completions where user_id = p_user group by day;
  if v_step > 0 then
    insert into coin_log (user_id, amount, reason, ref)
    select p_user, setting('coins_per_votes'), 'votes', k::text
      from generate_series(1, v_off / v_step) k;
    insert into coin_log (user_id, amount, reason, ref, created_at)
    select p_user, setting('coins_per_votes'), 'votes', (n / v_step)::text, created_at
      from (select created_at, v_off + row_number() over (order by id) as n from votes where user_id = p_user) v
     where n % v_step = 0
    on conflict do nothing;
  end if;
end $$;

-- coin state: vote count includes the votes deleted by hard resets
create or replace function public.coin_state(p_user uuid)
returns json language sql stable set search_path = public as $$
  with n as (select votes_ever(p_user) as votes)
  select json_build_object(
    'balance', coalesce((select sum(amount) from coin_log where user_id = p_user), 0),
    'daily_claimed', exists (select 1 from coin_log where user_id = p_user and reason = 'daily'
                                                    and ref = utc_today()::text),
    'votes_to_bonus', setting('coins_votes_step') - n.votes % greatest(setting('coins_votes_step'), 1),
    'votes', n.votes,
    'guest', coalesce((select is_anonymous from auth.users where id = p_user), true),
    'setup_claimed', exists (select 1 from coin_log where user_id = p_user and reason = 'setup'
                                                    and ref = utc_today()::text),
    'daily_amount', setting('coins_daily'),
    'votes_amount', setting('coins_per_votes'),
    'votes_step', setting('coins_votes_step'),
    'setup_amount', setting('coins_setup'))
    from n
$$;

create or replace function public.reset_scores(p_category_slug text)
returns text language plpgsql set search_path = public as $$
declare
  v_cat   uuid;
  v_after bigint;
  v_n     bigint;
begin
  select id into v_cat from categories where slug = p_category_slug;
  if v_cat is null then
    raise exception 'Unknown category %', p_category_slug;
  end if;
  lock table votes in exclusive mode;

  -- voted = seen: keep that knowledge
  insert into user_seen (user_id, item_id)
  select distinct v.user_id, x.id
    from votes v, unnest(array[v.winner_id, v.loser_id]) as x(id)
   where v.category_id = v_cat and v.user_id is not null
     and not exists (select 1 from user_unseen u where u.user_id = v.user_id and u.item_id = x.id)
  on conflict do nothing;

  -- the coins count of each voter goes on from the same number
  insert into vote_offsets (user_id, removed)
  select user_id, count(*) from votes where category_id = v_cat and user_id is not null group by user_id
  on conflict (user_id) do update set removed = vote_offsets.removed + excluded.removed;

  select coalesce(max(id), 0) into v_after from votes;
  insert into score_resets (category_id, after_vote_id) values (v_cat, v_after);

  delete from votes where category_id = v_cat;
  get diagnostics v_n = row_count;
  delete from matchups where category_id = v_cat;
  delete from pool_scores s using pools p where p.id = s.pool_id and p.category_id = v_cat;
  delete from rank_snapshot_days where category_id = v_cat;
  delete from item_score_history where category_id = v_cat;
  return format('%s reset: %s votes deleted, every score back to 1000', p_category_slug, v_n);
end $$;

-- Guest merge: + votes removed by hard resets.
create or replace function public.merge_guest(p_token uuid)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_uid   uuid := auth.uid();
  v_guest uuid;
  v_votes integer;
begin
  if v_uid is null or coalesce((select is_anonymous from auth.users where id = v_uid), true) then
    raise exception 'Log in to an account first';
  end if;
  delete from guest_merge_tokens
   where token = p_token and created_at > now() - interval '1 day'
  returning guest_id into v_guest;
  if v_guest is null or v_guest = v_uid then
    return json_build_object('merged_votes', 0);
  end if;

  -- the same lock as vote(): none of the two users is voting meanwhile
  perform pg_advisory_xact_lock(hashtext('vote:' || v_guest::text));
  perform pg_advisory_xact_lock(hashtext('vote:' || v_uid::text));

  -- votes removed by hard resets still count for the "every 10 votes" coins (before the votes move: the coins
  -- trigger on that update rebuilds both users' coins)
  insert into vote_offsets (user_id, removed)
  select v_uid, removed from vote_offsets where user_id = v_guest
  on conflict (user_id) do update set removed = vote_offsets.removed + excluded.removed;
  delete from vote_offsets where user_id = v_guest;

  update votes set user_id = v_uid where user_id = v_guest;
  get diagnostics v_votes = row_count;
  update matchups set user_id = v_uid where user_id = v_guest;
  insert into user_unseen (user_id, item_id, created_at)
  select v_uid, item_id, created_at from user_unseen where user_id = v_guest
  on conflict do nothing;
  delete from user_unseen where user_id = v_guest;
  insert into daily_completions (user_id, day, category_id, completed_at)
  select v_uid, day, category_id, completed_at from daily_completions where user_id = v_guest
  on conflict do nothing;
  delete from daily_completions where user_id = v_guest;
  delete from pools where kind = 'user' and user_id = v_guest;
  insert into user_seen (user_id, item_id, created_at)
  select v_uid, item_id, created_at from user_seen where user_id = v_guest
  on conflict do nothing;
  delete from user_seen where user_id = v_guest;
  insert into category_setups (user_id, category_id, done_at)
  select v_uid, category_id, done_at from category_setups where user_id = v_guest
  on conflict do nothing;
  delete from category_setups where user_id = v_guest;
  -- grid coins: one per UTC day, whoever earned it first
  insert into coin_log (user_id, amount, reason, ref, created_at)
  select v_uid, amount, reason, ref, created_at from coin_log where user_id = v_guest and reason = 'setup'
  on conflict do nothing;
  delete from coin_log where user_id = v_guest and reason = 'setup';

  if v_votes > 0 then
    perform recompute_user_pools(v_uid);
  end if;
  perform recompute_coins(v_uid); -- also when only reset-deleted votes moved
  return json_build_object('merged_votes', v_votes);
end $$;

revoke all on function public.votes_ever(uuid)     from public, anon, authenticated;
revoke all on function public.reset_scores(text)   from public, anon, authenticated;
revoke all on function public.recompute_coins(uuid) from public, anon, authenticated;
revoke all on function public.award_vote_coins()   from public, anon, authenticated;
revoke all on function public.coin_state(uuid)     from public, anon, authenticated;
