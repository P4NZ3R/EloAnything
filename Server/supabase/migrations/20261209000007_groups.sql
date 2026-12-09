-- Friend groups.
--   * A group has its own pool per category. A vote counts in global + personal + every group of the voter.
--   * A group includes its members' earlier votes: joining or leaving rebuilds the group's pools from the log.
--   * Creating / joining needs an email account (not a guest) and a display name. Invite = 8-char code.
--   * After a vote, stats.group_picks lists what fellow group members picked on that pair.
--   Limits (settings): group_max_members, groups_per_user. Keeps join/leave rebuilds small.

insert into public.settings (key, value, note) values
  ('rank_min_matches_group', 5,  'Matches an item needs in a group pool before it gets a rank and tier'),
  ('group_max_members',      50, 'Members per group'),
  ('groups_per_user',        10, 'Groups one user can be in');

create table public.groups (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(btrim(name)) between 2 and 40),
  invite_code text not null unique,
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now()
);

create table public.group_members (
  group_id  uuid not null references public.groups (id) on delete cascade,
  user_id   uuid not null references auth.users (id) on delete cascade,
  role      text not null default 'member' check (role in ('owner', 'member')),
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
create index group_members_user_idx on public.group_members (user_id);

-- ---------------------------------------------------------------------------
-- Pools: third kind 'group'
-- ---------------------------------------------------------------------------
alter table public.pools add column group_id uuid references public.groups (id) on delete cascade;

do $$
declare c text;
begin
  for c in select conname from pg_constraint where conrelid = 'public.pools'::regclass and contype = 'c' loop
    execute format('alter table public.pools drop constraint %I', c);
  end loop;
end $$;
alter table public.pools
  add constraint pools_kind  check (kind in ('global', 'user', 'group')),
  add constraint pools_owner check ((kind = 'user') = (user_id is not null) and (kind = 'group') = (group_id is not null));
create unique index pools_one_per_group on public.pools (category_id, group_id) where kind = 'group';

create or replace function public.ensure_group_pool(p_category uuid, p_group uuid)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  select id into v_id from pools where category_id = p_category and kind = 'group' and group_id = p_group;
  if v_id is null then
    insert into pools (category_id, kind, group_id) values (p_category, 'group', p_group)
    on conflict do nothing returning id into v_id;
    if v_id is null then
      select id into v_id from pools where category_id = p_category and kind = 'group' and group_id = p_group;
    end if;
  end if;
  return v_id;
end $$;

-- Pools a new vote by p_user in p_category updates (global first). Keep in agreement with pool_counts_vote().
-- A shared advisory lock per group: a join/leave rebuild (exclusive) never runs while a vote is being applied.
create or replace function public.pools_for_vote(p_category uuid, p_user uuid)
returns setof uuid language plpgsql set search_path = public as $$
declare g uuid;
begin
  return query select id from pools where category_id = p_category and kind = 'global';
  if p_user is not null then
    return next ensure_user_pool(p_category, p_user);
    for g in select group_id from group_members where user_id = p_user order by group_id loop
      perform pg_advisory_xact_lock_shared(hashtext('group:' || g::text));
      return next ensure_group_pool(p_category, g);
    end loop;
  end if;
end $$;

create or replace function public.pool_counts_vote(p public.pools, p_user uuid)
returns boolean language sql stable set search_path = public as $$
  select case p.kind
    when 'global' then true
    when 'user'   then p.user_id = p_user
    when 'group'  then exists (select 1 from group_members m where m.group_id = p.group_id and m.user_id = p_user)
    else false end
$$;

create or replace function public.recompute_group(p_group uuid)
returns integer language plpgsql set search_path = public as $$
declare
  c uuid;
  n integer := 0;
begin
  perform pg_advisory_xact_lock(hashtext('group:' || p_group::text));
  for c in select id from categories loop
    n := n + recompute_pool(ensure_group_pool(c, p_group));
  end loop;
  return n;
end $$;

-- guest merge: rebuild the account's personal pools and its groups
create or replace function public.recompute_user_pools(p_user uuid)
returns integer language plpgsql set search_path = public as $$
declare
  p public.pools;
  g uuid;
  n integer := 0;
begin
  perform ensure_user_pool(c.category_id, p_user)
     from (select distinct category_id from votes where user_id = p_user) c;
  for p in select * from pools where kind = 'user' and user_id = p_user loop
    perform recompute_pool(p.id);
    n := n + 1;
  end loop;
  for g in select group_id from group_members where user_id = p_user loop
    perform recompute_group(g);
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------------
-- Visibility
-- ---------------------------------------------------------------------------
create or replace function public.is_group_member(p_group uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from group_members where group_id = p_group and user_id = auth.uid())
$$;

create or replace function public.shares_group_with(p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from group_members a join group_members b on b.group_id = a.group_id
                  where a.user_id = auth.uid() and b.user_id = p_user)
$$;

alter table public.groups        enable row level security;
alter table public.group_members enable row level security;
create policy "groups: members" on public.groups for select using (public.is_group_member(id));
create policy "group members: fellow members" on public.group_members for select using (public.is_group_member(group_id));
revoke all on public.groups, public.group_members from anon, authenticated;
grant select on public.groups, public.group_members to authenticated;

drop policy "pools: global or own" on public.pools;
create policy "pools: global, own or my groups" on public.pools for select
  using (kind = 'global' or user_id = auth.uid() or (kind = 'group' and public.is_group_member(group_id)));
drop policy "pool scores: readable pools" on public.pool_scores;
create policy "pool scores: readable pools" on public.pool_scores for select
  using (exists (select 1 from public.pools p
                  where p.id = pool_id
                    and (p.kind = 'global' or p.user_id = auth.uid()
                         or (p.kind = 'group' and public.is_group_member(p.group_id)))));

drop policy "profiles: own" on public.profiles;
create policy "profiles: own or fellow members" on public.profiles for select
  using (user_id = auth.uid() or public.shares_group_with(user_id));

-- ---------------------------------------------------------------------------
-- Group leaderboards (one row per group of mine x item; filter by group_id + category_slug)
-- ---------------------------------------------------------------------------
create view public.group_item_rankings
with (security_invoker = true) as
with gp as (
  select p.id as pool_id, p.group_id, p.category_id from public.pools p where p.kind = 'group'
), m as (
  select gp.group_id, i.id, i.category_id, i.title, i.subtitle, i.image_url,
         coalesce(s.score, 1000) as score, coalesce(s.matches, 0) as matches, coalesce(s.wins, 0) as wins
    from gp
    join public.items i on i.category_id = gp.category_id and i.active
    left join public.pool_scores s on s.pool_id = gp.pool_id and s.item_id = i.id
), rated as (
  select group_id, id,
         rank()   over (partition by group_id, category_id order by score desc) as rnk,
         count(*) over (partition by group_id, category_id)                     as total
    from m where matches >= public.setting('rank_min_matches_group')
)
select m.group_id, m.id, m.category_id, c.slug as category_slug,
       m.title, m.subtitle, m.image_url, m.score, m.matches, m.wins,
       r.rnk as rank,
       case when r.id is null then null else public.elo_tier(r.rnk, r.total) end as tier,
       public.setting('rank_min_matches_group') as min_matches,
       null::integer as prev_rank,
       null::date    as prev_day
  from m
  join public.categories c on c.id = m.category_id
  left join rated r on r.group_id = m.group_id and r.id = m.id;

revoke all on public.group_item_rankings from public, anon;
grant select on public.group_item_rankings to authenticated;

-- ---------------------------------------------------------------------------
-- Post-vote stats: + what fellow group members picked (latest vote each, since the reset)
-- ---------------------------------------------------------------------------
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
                where p.category_id = p_category and p.kind = 'global'),
    'group_picks', (
      select coalesce(json_agg(json_build_object('name', coalesce(pr.display_name, 'Someone'), 'pick', x.winner_id)
                               order by pr.display_name), '[]')
        from (select distinct on (gv.user_id) gv.user_id, gv.winner_id
                from votes gv
               where gv.category_id = p_category
                 and least(gv.winner_id, gv.loser_id) = least(p_winner, p_loser)
                 and greatest(gv.winner_id, gv.loser_id) = greatest(p_winner, p_loser)
                 and gv.id > last_reset_vote(p_category)
                 and gv.user_id <> auth.uid()
                 and gv.user_id in (select b.user_id from group_members a
                                      join group_members b on b.group_id = a.group_id
                                     where a.user_id = auth.uid())
               order by gv.user_id, gv.id desc
               limit 50) x
        left join profiles pr on pr.user_id = x.user_id))
    from votes v
   where v.category_id = p_category
     and least(v.winner_id, v.loser_id) = least(p_winner, p_loser)
     and greatest(v.winner_id, v.loser_id) = greatest(p_winner, p_loser)
     and v.id > last_reset_vote(p_category)
$$;

-- ---------------------------------------------------------------------------
-- Group RPCs
-- ---------------------------------------------------------------------------
create or replace function public.require_member_account()
returns uuid language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null or coalesce((select is_anonymous from auth.users where id = v_uid), true) then
    raise exception 'Groups need an account: add your email on the Account page first';
  end if;
  if not exists (select 1 from profiles where user_id = v_uid) then
    raise exception 'Choose a display name on the Account page first';
  end if;
  if (select count(*) from group_members where user_id = v_uid) >= setting('groups_per_user') then
    raise exception 'You are already in % groups', setting('groups_per_user');
  end if;
  return v_uid;
end $$;

create or replace function public.new_invite_code()
returns text language sql volatile as $$
  -- 8 chars, no look-alikes (0/O, 1/I/L)
  select string_agg(substr('23456789ABCDEFGHJKMNPQRSTUVWXYZ', 1 + floor(random() * 31)::integer, 1), '')
    from generate_series(1, 8)
$$;

create or replace function public.create_group(p_name text)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_uid  uuid := require_member_account();
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  g      public.groups;
begin
  if char_length(v_name) not between 2 and 40 then
    raise exception 'A group name must be 2 to 40 characters';
  end if;
  loop
    begin
      insert into groups (name, invite_code, created_by) values (v_name, new_invite_code(), v_uid) returning * into g;
      exit;
    exception when unique_violation then
      -- invite code collision: try another
    end;
  end loop;
  insert into group_members (group_id, user_id, role) values (g.id, v_uid, 'owner');
  perform recompute_group(g.id); -- the creator's earlier votes count
  return json_build_object('id', g.id, 'name', g.name, 'invite_code', g.invite_code);
end $$;

create or replace function public.join_group(p_code text)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := require_member_account();
  g     public.groups;
begin
  select * into g from groups where invite_code = upper(btrim(p_code));
  if g.id is null then
    raise exception 'Unknown invite code';
  end if;
  if exists (select 1 from group_members where group_id = g.id and user_id = v_uid) then
    return json_build_object('id', g.id, 'name', g.name, 'invite_code', g.invite_code);
  end if;
  if (select count(*) from group_members where group_id = g.id) >= setting('group_max_members') then
    raise exception 'This group is full';
  end if;
  insert into group_members (group_id, user_id) values (g.id, v_uid);
  perform recompute_group(g.id); -- the new member's earlier votes now count in the group
  return json_build_object('id', g.id, 'name', g.name, 'invite_code', g.invite_code);
end $$;

create or replace function public.leave_group(p_group uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid  uuid := auth.uid();
  v_role text;
begin
  delete from group_members where group_id = p_group and user_id = v_uid returning role into v_role;
  if v_role is null then
    raise exception 'You are not in this group';
  end if;
  if not exists (select 1 from group_members where group_id = p_group) then
    delete from groups where id = p_group; -- last member: the group and its pools go
    return;
  end if;
  if v_role = 'owner' then
    update group_members set role = 'owner'
     where group_id = p_group
       and user_id = (select user_id from group_members where group_id = p_group order by joined_at limit 1);
  end if;
  perform recompute_group(p_group); -- the leaver's votes no longer count here
end $$;

-- My groups with members (names only).
create or replace function public.my_groups()
returns json language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_object(
           'id', g.id, 'name', g.name, 'invite_code', g.invite_code, 'role', me.role,
           'members', (select json_agg(json_build_object('name', coalesce(p.display_name, 'Someone'),
                                                         'role', m.role, 'is_me', m.user_id = auth.uid())
                                       order by m.joined_at)
                         from group_members m left join profiles p on p.user_id = m.user_id
                        where m.group_id = g.id))
           order by g.name), '[]')
    from group_members me join groups g on g.id = me.group_id
   where me.user_id = auth.uid()
$$;

revoke all on function public.ensure_group_pool(uuid, uuid)  from public, anon, authenticated;
revoke all on function public.recompute_group(uuid)          from public, anon, authenticated;
revoke all on function public.require_member_account()       from public, anon, authenticated;
revoke all on function public.new_invite_code()              from public, anon, authenticated;
revoke all on function public.create_group(text)             from public, anon;
revoke all on function public.join_group(text)               from public, anon;
revoke all on function public.leave_group(uuid)              from public, anon;
revoke all on function public.my_groups()                    from public, anon;
grant execute on function public.create_group(text)          to authenticated;
grant execute on function public.join_group(text)            to authenticated;
grant execute on function public.leave_group(uuid)           to authenticated;
grant execute on function public.my_groups()                 to authenticated;
