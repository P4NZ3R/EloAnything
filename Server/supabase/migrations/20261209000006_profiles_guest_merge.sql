-- Display names and merging a guest's progress into an existing account.
--
-- Merge flow (magic-link login from a guest session):
--   1. while still the guest, the site calls create_merge_token() and keeps the token in the browser;
--   2. after the magic link signs the user into their existing account, the site calls merge_guest(token):
--      the guest's votes, "not seen" items and daily completions move to the account, the guest's personal
--      pools are dropped and the account's pools are rebuilt from its (now larger) vote log.
--   The token proves the caller held the guest session. Global pools do not change (same votes, other owner).

-- ---------------------------------------------------------------------------
-- Profiles
-- ---------------------------------------------------------------------------
create table public.profiles (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 2 and 24),
  updated_at   timestamptz not null default now()
);

alter table public.profiles enable row level security;
create policy "profiles: own" on public.profiles for select using (user_id = auth.uid());
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;

create or replace function public.set_display_name(p_name text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  if char_length(v_name) not between 2 and 24 then
    raise exception 'A name must be 2 to 24 characters';
  end if;
  insert into profiles (user_id, display_name) values (auth.uid(), v_name)
  on conflict (user_id) do update set display_name = excluded.display_name, updated_at = now();
  return v_name;
end $$;

-- ---------------------------------------------------------------------------
-- Rebuild every pool a user's votes feed (personal pools; the groups migration extends it)
-- ---------------------------------------------------------------------------
create or replace function public.recompute_user_pools(p_user uuid)
returns integer language plpgsql set search_path = public as $$
declare
  p public.pools;
  n integer := 0;
begin
  -- personal pools for every category the user has votes in
  perform ensure_user_pool(c.category_id, p_user)
     from (select distinct category_id from votes where user_id = p_user) c;
  for p in select * from pools where kind = 'user' and user_id = p_user loop
    perform recompute_pool(p.id);
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------------
-- Guest merge
-- ---------------------------------------------------------------------------
create table public.guest_merge_tokens (
  token      uuid primary key default gen_random_uuid(),
  guest_id   uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.guest_merge_tokens enable row level security;  -- no policies: RPCs only
revoke all on public.guest_merge_tokens from anon, authenticated;

create or replace function public.create_merge_token()
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid   uuid := auth.uid();
  v_token uuid;
begin
  if v_uid is null or not coalesce((select is_anonymous from auth.users where id = v_uid), false) then
    raise exception 'Only a guest session can be merged';
  end if;
  delete from guest_merge_tokens where guest_id = v_uid or created_at < now() - interval '1 day';
  insert into guest_merge_tokens (guest_id) values (v_uid) returning token into v_token;
  return v_token;
end $$;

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

  if v_votes > 0 then
    perform recompute_user_pools(v_uid);
  end if;
  return json_build_object('merged_votes', v_votes);
end $$;

revoke all on function public.recompute_user_pools(uuid) from public, anon, authenticated;
revoke all on function public.set_display_name(text)     from public, anon;
revoke all on function public.create_merge_token()       from public, anon;
revoke all on function public.merge_guest(uuid)          from public, anon;
grant execute on function public.set_display_name(text)  to authenticated;
grant execute on function public.create_merge_token()    to authenticated;
grant execute on function public.merge_guest(uuid)       to authenticated;
