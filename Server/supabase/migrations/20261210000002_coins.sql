-- Coins. Earned server-side only:
--   * +coins_daily (100) for the first daily set completed each UTC day (any category, once a day);
--   * +coins_per_votes (5) every coins_votes_step (10) votes, all categories together, no daily cap.
-- coin_log is the source of truth (balance = sum). Earning rows are keyed (user, reason, ref) so they are
-- written once: ref = the day for 'daily', the milestone number (10th vote = 1, 20th = 2, ...) for 'votes'.
-- Earned coins can always be rebuilt from daily_completions + votes (recompute_coins): the guest merge does that.
-- Spending (later) will add rows with other reasons, never touched by recompute_coins.
-- Mirror for mock mode: src/lib/coins.ts. Load: one indexed count per vote + one small row every 10 votes.

insert into public.settings (key, value, note) values
  ('coins_daily',      100, 'Coins for the first daily set completed each UTC day'),
  ('coins_per_votes',    5, 'Coins every coins_votes_step votes'),
  ('coins_votes_step',  10, 'Votes needed for coins_per_votes coins');

create table public.coin_log (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  amount     integer not null,
  reason     text not null check (reason in ('daily', 'votes')),
  ref        text not null,
  created_at timestamptz not null default now(),
  unique (user_id, reason, ref)
);

alter table public.coin_log enable row level security;
create policy "coin log: own" on public.coin_log for select using (user_id = auth.uid());
revoke all on public.coin_log from anon, authenticated;
grant select on public.coin_log to authenticated;

create or replace function public.award_daily_coins()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into coin_log (user_id, amount, reason, ref)
  values (new.user_id, setting('coins_daily'), 'daily', new.day::text)
  on conflict do nothing;
  return null;
end $$;

create trigger daily_completions_coins after insert on public.daily_completions
for each row execute function public.award_daily_coins();

create or replace function public.award_vote_coins()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_step integer := setting('coins_votes_step');
  v_n    bigint;
begin
  if new.user_id is null then
    return null;
  end if;
  select count(*) into v_n from votes where user_id = new.user_id;
  if v_step > 0 and v_n % v_step = 0 then
    insert into coin_log (user_id, amount, reason, ref)
    values (new.user_id, setting('coins_per_votes'), 'votes', (v_n / v_step)::text)
    on conflict do nothing;
  end if;
  return null;
end $$;

create trigger votes_coins after insert on public.votes
for each row execute function public.award_vote_coins();

-- Rebuild a user's earned coins from their daily completions and vote count.
create or replace function public.recompute_coins(p_user uuid)
returns void language plpgsql set search_path = public as $$
declare
  v_step integer := setting('coins_votes_step');
begin
  delete from coin_log where user_id = p_user and reason in ('daily', 'votes');
  insert into coin_log (user_id, amount, reason, ref, created_at)
  select p_user, setting('coins_daily'), 'daily', day::text, min(completed_at)
    from daily_completions where user_id = p_user group by day;
  if v_step > 0 then
    insert into coin_log (user_id, amount, reason, ref, created_at)
    select p_user, setting('coins_per_votes'), 'votes', (n / v_step)::text, created_at
      from (select created_at, row_number() over (order by id) as n from votes where user_id = p_user) v
     where n % v_step = 0;
  end if;
end $$;

-- the guest merge moves votes with one UPDATE: rebuild both users' coins after it
create or replace function public.votes_moved_coins()
returns trigger language plpgsql security definer set search_path = public as $$
declare u uuid;
begin
  for u in select o.user_id from old_votes o join new_votes n on n.id = o.id
            where o.user_id is distinct from n.user_id and o.user_id is not null
           union
           select n.user_id from old_votes o join new_votes n on n.id = o.id
            where o.user_id is distinct from n.user_id and n.user_id is not null loop
    perform recompute_coins(u);
  end loop;
  return null;
end $$;

create trigger votes_moved_coins after update on public.votes
referencing old table as old_votes new table as new_votes
for each statement execute function public.votes_moved_coins();

-- Balance and progress, shown in the header and the Account page.
create or replace function public.coin_state(p_user uuid)
returns json language sql stable set search_path = public as $$
  select json_build_object(
    'balance', coalesce((select sum(amount) from coin_log where user_id = p_user), 0),
    'daily_claimed', exists (select 1 from coin_log where user_id = p_user and reason = 'daily'
                                                    and ref = utc_today()::text),
    'votes_to_bonus', setting('coins_votes_step')
                      - (select count(*) from votes where user_id = p_user) % greatest(setting('coins_votes_step'), 1),
    'daily_amount', setting('coins_daily'),
    'votes_amount', setting('coins_per_votes'),
    'votes_step', setting('coins_votes_step'))
$$;

create or replace function public.my_coins()
returns json language sql stable security definer set search_path = public as $$
  select case when auth.uid() is null then null else coin_state(auth.uid()) end
$$;

-- vote() and vote_daily() also return the coin state after the vote (no extra request to show "+5")
create or replace function public.vote(p_matchup_id uuid, p_winner_id uuid)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_res json;
begin
  if v_uid is null then
    raise exception 'Unknown matchup';
  end if;
  if exists (select 1 from matchups where id = p_matchup_id and user_id = v_uid
                and created_at < now() - interval '1 hour' and voted_at is null) then
    raise exception 'Matchup expired';
  end if;
  v_res := cast_vote(v_uid, p_matchup_id, p_winner_id);
  -- separate statement: coin_state() (stable) must see the vote just inserted
  return (v_res::jsonb || jsonb_build_object('coins', coin_state(v_uid)))::json;
end $$;

create or replace function public.vote_daily(p_category_slug text, p_slot integer, p_winner_id uuid)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_uid   uuid := auth.uid();
  v_cat   uuid;
  v_day   date := utc_today();
  d       public.daily_duels;
  v_mid   uuid;
  v_res   json;
  v_daily json;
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
  v_daily := daily_state(v_uid, v_cat, v_day); -- may record the completion (+ daily coins)
  return jsonb_build_object('vote', v_res::jsonb || jsonb_build_object('coins', coin_state(v_uid)),
                            'daily', v_daily)::json;
end $$;

revoke all on function public.award_daily_coins()    from public, anon, authenticated;
revoke all on function public.award_vote_coins()     from public, anon, authenticated;
revoke all on function public.votes_moved_coins()    from public, anon, authenticated;
revoke all on function public.recompute_coins(uuid)  from public, anon, authenticated;
revoke all on function public.coin_state(uuid)       from public, anon, authenticated;
revoke all on function public.my_coins()             from public, anon;
grant execute on function public.my_coins()          to authenticated;
