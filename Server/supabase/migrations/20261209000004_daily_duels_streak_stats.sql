-- Daily duels, streaks and post-vote stats.
--   * Every UTC day each category has N shared duels (setting daily_duels_per_category), the same for everyone.
--     They are created by the first visitor of the day (no scheduled job): items are picked in md5(day, category,
--     item) order (the "seed"), then sorted by global score and paired neighbour with neighbour (close duels).
--   * A duel counts as done for a user once they voted that pair (any time since the category's last reset).
--     Duels with an item the user marked "not seen" are skipped for them.
--   * Finishing the daily set of at least one category on a day extends the user's streak.
--   * vote() / vote_daily() also return the community split of the duel and both items' totals.

insert into public.settings (key, value, note) values
  ('daily_duels_per_category', 10, 'Shared daily duels per category (applies from the next day that is generated)');

create or replace function public.utc_today()
returns date language sql stable as $$ select (now() at time zone 'utc')::date $$;

create table public.daily_duels (
  day         date     not null,
  category_id uuid     not null references public.categories (id) on delete cascade,
  slot        smallint not null,
  item_a      uuid     not null references public.items (id),
  item_b      uuid     not null references public.items (id),
  primary key (day, category_id, slot)
);

create table public.daily_completions (
  user_id      uuid        not null references auth.users (id) on delete cascade,
  day          date        not null,
  category_id  uuid        not null references public.categories (id) on delete cascade,
  completed_at timestamptz not null default now(),
  primary key (user_id, day, category_id)
);

alter table public.matchups
  add column daily_day  date,
  add column daily_slot smallint;

-- split of a pair across all users
create index votes_pair_idx on public.votes
  (category_id, least(winner_id, loser_id), greatest(winner_id, loser_id));

alter table public.daily_duels       enable row level security;
alter table public.daily_completions enable row level security;
create policy "daily duels: readable" on public.daily_duels for select using (true);
create policy "daily completions: own" on public.daily_completions for select using (user_id = auth.uid());
revoke all on public.daily_duels, public.daily_completions from anon, authenticated;
grant select on public.daily_duels to anon, authenticated;
grant select on public.daily_completions to authenticated;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function public.last_reset_vote(p_category uuid)
returns bigint language sql stable set search_path = public as $$
  select coalesce(max(after_vote_id), 0) from score_resets where category_id = p_category
$$;

-- The day's duels of a category; created on first use (deterministic, race-safe).
create or replace function public.ensure_daily_duels(p_category uuid, p_day date)
returns void language plpgsql set search_path = public as $$
declare
  v_pool uuid;
begin
  if exists (select 1 from daily_duels where day = p_day and category_id = p_category) then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtext('daily:' || p_category::text || p_day::text));
  if exists (select 1 from daily_duels where day = p_day and category_id = p_category) then
    return;
  end if;

  select id into v_pool from pools where category_id = p_category and kind = 'global';
  insert into daily_duels (day, category_id, slot, item_a, item_b)
  select p_day, p_category, (rn + 1) / 2,
         max(id::text) filter (where rn % 2 = 1)::uuid,
         max(id::text) filter (where rn % 2 = 0)::uuid
    from (
      select id, row_number() over (order by score, seed) as rn
        from (
          select i.id, i.score, md5(p_day::text || p_category::text || i.id::text) as seed
            from pool_items(v_pool) i
           order by seed
           limit 2 * greatest(setting('daily_duels_per_category'), 0)
        ) picked
    ) ordered
   group by (rn + 1) / 2
  having count(*) = 2;
end $$;

-- Community split of a pair and both items' global totals (after the vote).
create or replace function public.vote_stats(p_category uuid, p_winner uuid, p_loser uuid)
returns json language sql stable set search_path = public as $$
  select json_build_object(
    'pair_votes',        count(*),
    'pair_winner_votes', count(*) filter (where v.winner_id = p_winner),
    'winner', (select json_build_object('matches', coalesce(s.matches, 0), 'wins', coalesce(s.wins, 0))
                 from pools p left join pool_scores s on s.pool_id = p.id and s.item_id = p_winner
                where p.category_id = p_category and p.kind = 'global'),
    'loser',  (select json_build_object('matches', coalesce(s.matches, 0), 'wins', coalesce(s.wins, 0))
                 from pools p left join pool_scores s on s.pool_id = p.id and s.item_id = p_loser
                where p.category_id = p_category and p.kind = 'global'))
    from votes v
   where v.category_id = p_category
     and least(v.winner_id, v.loser_id) = least(p_winner, p_loser)
     and greatest(v.winner_id, v.loser_id) = greatest(p_winner, p_loser)
     and v.id > last_reset_vote(p_category)
$$;

-- Streak: consecutive UTC days with a completed daily set (alive while today or yesterday is done).
create or replace function public.user_streak(p_user uuid)
returns json language sql stable set search_path = public as $$
  with d as (select distinct day from daily_completions where user_id = p_user),
  g as (select day, day - (row_number() over (order by day))::integer as grp from d),
  islands as (select max(day) as last_day, count(*) as n from g group by grp)
  select json_build_object(
    'current',    coalesce((select n from islands where last_day >= utc_today() - 1), 0),
    'best',       coalesce((select max(n) from islands), 0),
    'today_done', exists (select 1 from d where day = utc_today()))
$$;

-- The user's daily duels of one category with their status; records the completion when all are done.
create or replace function public.daily_state(p_user uuid, p_category uuid, p_day date)
returns json language plpgsql set search_path = public as $$
declare
  v_after  bigint := last_reset_vote(p_category);
  v_pool   uuid;
  v_duels  json;
  v_pending integer;
  v_voted  integer;
begin
  perform ensure_daily_duels(p_category, p_day);
  select id into v_pool from pools where category_id = p_category and kind = 'global';

  with pi as materialized (
    select json_build_object('id', i.id, 'title', i.title, 'subtitle', i.subtitle,
                             'image_url', i.image_url, 'score', i.score, 'matches', i.matches) as j, i.id
      from pool_items(v_pool) i
     where i.id in (select item_a from daily_duels where day = p_day and category_id = p_category
                    union all
                    select item_b from daily_duels where day = p_day and category_id = p_category)
  ), d as (
    select dd.slot, a.j as ja, b.j as jb, dd.item_a, dd.item_b,
           (select v.winner_id from votes v
             where v.user_id = p_user and v.category_id = p_category and v.id > v_after
               and least(v.winner_id, v.loser_id) = least(dd.item_a, dd.item_b)
               and greatest(v.winner_id, v.loser_id) = greatest(dd.item_a, dd.item_b)
             order by v.id desc limit 1) as my_pick,
           exists (select 1 from user_unseen u where u.user_id = p_user and u.item_id in (dd.item_a, dd.item_b)) as unseen
      from daily_duels dd
      join pi a on a.id = dd.item_a
      join pi b on b.id = dd.item_b
     where dd.day = p_day and dd.category_id = p_category
  )
  select coalesce(json_agg(json_build_object(
           'slot', slot,
           'items', json_build_array(ja, jb),
           'status', case when my_pick is not null then 'voted' when unseen then 'skipped' else 'pending' end,
           'my_pick', my_pick,
           'stats', case when my_pick is not null
                         then vote_stats(p_category, my_pick,
                                         case when my_pick = item_a then item_b else item_a end) end)
           order by slot), '[]'),
         count(*) filter (where my_pick is null and not unseen),
         count(*) filter (where my_pick is not null)
    into v_duels, v_pending, v_voted
    from d;

  if v_pending = 0 and v_voted > 0 and p_day = utc_today() then
    insert into daily_completions (user_id, day, category_id) values (p_user, p_day, p_category)
    on conflict do nothing;
  end if;

  return json_build_object('day', p_day, 'duels', v_duels, 'done', v_pending = 0 and v_voted > 0,
                           'streak', user_streak(p_user));
end $$;

-- ---------------------------------------------------------------------------
-- Voting: shared core used by vote() and vote_daily()
-- ---------------------------------------------------------------------------
create or replace function public.cast_vote(p_uid uuid, p_matchup uuid, p_winner uuid)
returns json language plpgsql set search_path = public as $$
declare
  m        public.matchups;
  v_loser  uuid;
  v_pool   uuid;
  v_global uuid;
  r        record;
  g        record;
begin
  -- one user's votes run one at a time (no duplicate pair); elo_apply locks the score rows, so votes of
  -- different users on the same items are applied one after the other on the latest scores
  perform pg_advisory_xact_lock(hashtext('vote:' || p_uid::text));

  select * into m from matchups where id = p_matchup for update;
  if m.id is null or m.user_id is distinct from p_uid then
    raise exception 'Unknown matchup';
  end if;
  if m.voted_at is not null then
    raise exception 'Matchup already voted';
  end if;
  if p_winner not in (m.item_a, m.item_b) then
    raise exception 'Winner is not part of this matchup';
  end if;

  v_loser := case when p_winner = m.item_a then m.item_b else m.item_a end;
  if v_loser = any(voted_opponents(p_uid, m.category_id, p_winner)) then
    raise exception 'You already voted this pair';
  end if;

  update matchups set voted_at = now() where id = m.id;
  insert into votes (matchup_id, category_id, winner_id, loser_id, user_id)
  values (m.id, m.category_id, p_winner, v_loser, p_uid);

  select id into v_global from pools where category_id = m.category_id and kind = 'global';
  for v_pool in select pools_for_vote(m.category_id, p_uid) loop
    select * into r from elo_apply(v_pool, p_winner, v_loser);
    if v_pool = v_global then
      g := r;
    end if;
  end loop;

  return json_build_object(
    'winner_id', p_winner, 'loser_id', v_loser, 'delta', g.delta, 'k', g.k,
    'winner_score', g.winner_score, 'loser_score', g.loser_score,
    'stats', vote_stats(m.category_id, p_winner, v_loser)
  );
end $$;

create or replace function public.vote(p_matchup_id uuid, p_winner_id uuid)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Unknown matchup';
  end if;
  if exists (select 1 from matchups where id = p_matchup_id and user_id = v_uid
                and created_at < now() - interval '1 hour' and voted_at is null) then
    raise exception 'Matchup expired';
  end if;
  return cast_vote(v_uid, p_matchup_id, p_winner_id);
end $$;

-- ---------------------------------------------------------------------------
-- Daily RPCs
-- ---------------------------------------------------------------------------
create or replace function public.get_daily(p_category_slug text)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_cat uuid;
begin
  if v_uid is null then
    raise exception 'Not signed in';
  end if;
  select id into v_cat from categories where slug = p_category_slug;
  if v_cat is null then
    raise exception 'Unknown category %', p_category_slug;
  end if;
  return daily_state(v_uid, v_cat, utc_today());
end $$;

create or replace function public.vote_daily(p_category_slug text, p_slot integer, p_winner_id uuid)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_uid  uuid := auth.uid();
  v_cat  uuid;
  v_day  date := utc_today();
  d      public.daily_duels;
  v_mid  uuid;
  v_res  json;
begin
  if v_uid is null then
    raise exception 'Not signed in';
  end if;
  select id into v_cat from categories where slug = p_category_slug;
  select * into d from daily_duels where day = v_day and category_id = v_cat and slot = p_slot;
  if d.slot is null then
    raise exception 'This daily duel is over: a new set started';
  end if;
  if exists (select 1 from user_unseen u where u.user_id = v_uid and u.item_id in (d.item_a, d.item_b)) then
    raise exception 'You marked one of these as not seen';
  end if;

  insert into matchups (category_id, item_a, item_b, user_id, daily_day, daily_slot)
  values (v_cat, d.item_a, d.item_b, v_uid, v_day, p_slot)
  returning id into v_mid;

  v_res := cast_vote(v_uid, v_mid, p_winner_id);
  return jsonb_build_object('vote', v_res, 'daily', daily_state(v_uid, v_cat, v_day))::json;
end $$;

create or replace function public.my_streak()
returns json language sql stable security definer set search_path = public as $$
  select case when auth.uid() is null
              then json_build_object('current', 0, 'best', 0, 'today_done', false)
              else user_streak(auth.uid()) end
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke all on function public.last_reset_vote(uuid)                 from public, anon, authenticated;
revoke all on function public.ensure_daily_duels(uuid, date)        from public, anon, authenticated;
revoke all on function public.vote_stats(uuid, uuid, uuid)          from public, anon, authenticated;
revoke all on function public.user_streak(uuid)                     from public, anon, authenticated;
revoke all on function public.daily_state(uuid, uuid, date)         from public, anon, authenticated;
revoke all on function public.cast_vote(uuid, uuid, uuid)           from public, anon, authenticated;

revoke all on function public.vote(uuid, uuid)                      from public, anon;
revoke all on function public.get_daily(text)                       from public, anon;
revoke all on function public.vote_daily(text, integer, uuid)       from public, anon;
revoke all on function public.my_streak()                           from public, anon;
grant execute on function public.vote(uuid, uuid)                   to authenticated;
grant execute on function public.get_daily(text)                    to authenticated;
grant execute on function public.vote_daily(text, integer, uuid)    to authenticated;
grant execute on function public.my_streak()                        to authenticated;
