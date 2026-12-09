-- EloAnything: leaderboards ("pools") and the vote log.
--
-- * votes is the source of truth: who voted, which pair, who won, in order.
-- * pool_scores is a cache of the ELO per pool, updated at each vote and rebuilt by recompute_scores().
--   A missing row means "1000, no matches", so new items join every pool with no write.
-- * Pools per category: 'global' (everyone) and 'user' (one person's votes). Groups come later:
--   only pools_for_vote() and pool_counts_vote() decide which votes feed which pool.
-- * Zero-sum invariant per pool: sum(score - 1000) over its rows = 0.
--
-- Changing the ELO formula (elo_apply / elo_item_k): ship it in a new migration that ends with
--   select public.recompute_scores();
-- so every score is replayed with the new formula when the migration is deployed.
-- Manual reset (SQL editor):  select public.reset_scores('films');

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.pools (
  id           uuid primary key default gen_random_uuid(),
  category_id  uuid not null references public.categories(id),
  kind         text not null check (kind in ('global', 'user')),
  user_id      uuid references auth.users(id) on delete cascade,
  created_at   timestamptz not null default now(),
  check ((kind = 'user') = (user_id is not null))
);
create unique index pools_one_global on public.pools (category_id) where kind = 'global';
create unique index pools_one_per_user on public.pools (category_id, user_id) where kind = 'user';

create table public.pool_scores (
  pool_id  uuid not null references public.pools(id) on delete cascade,
  item_id  uuid not null references public.items(id),
  score    integer not null default 1000,
  matches  integer not null default 0,
  wins     integer not null default 0,
  primary key (pool_id, item_id)
);
create index pool_scores_rank_idx on public.pool_scores (pool_id, score desc);

-- Manual resets: votes up to after_vote_id no longer count for that category (they are kept).
create table public.score_resets (
  id             bigint generated always as identity primary key,
  category_id    uuid not null references public.categories(id),
  after_vote_id  bigint not null,
  created_at     timestamptz not null default now()
);

-- The vote log keeps only facts; k/delta/scores belong to each pool and live in pool_scores.
alter table public.votes add column category_id uuid references public.categories(id);
update public.votes v set category_id = m.category_id from public.matchups m where m.id = v.matchup_id;
alter table public.votes alter column category_id set not null;
alter table public.votes
  drop column k,
  drop column delta,
  drop column winner_score_before,
  drop column loser_score_before;
create index votes_replay_idx on public.votes (category_id, id);
create index votes_user_idx on public.votes (user_id, category_id, id);

-- One global pool per category, now and for every new category.
insert into public.pools (category_id, kind) select id, 'global' from public.categories;

create or replace function public.categories_add_global_pool()
returns trigger language plpgsql as $$
begin
  insert into public.pools (category_id, kind) values (new.id, 'global');
  return new;
end $$;

create trigger categories_global_pool
  after insert on public.categories
  for each row execute function public.categories_add_global_pool();

-- ---------------------------------------------------------------------------
-- ELO on one pool (keep in sync with src/lib/elo.ts)
--   K_match = round((K(winner) + K(loser)) / 2), delta = max(1, round(K * (1 - E_winner)))
--   numeric rounding = half away from zero, like Math.round for these positive values
-- ---------------------------------------------------------------------------

create or replace function public.elo_apply(
  p_pool uuid, p_winner uuid, p_loser uuid,
  out k integer, out delta integer, out winner_score integer, out loser_score integer)
language plpgsql
set search_path = public
as $$
declare
  ws integer; wm integer; ls integer; lm integer;
begin
  insert into pool_scores (pool_id, item_id) values (p_pool, p_winner), (p_pool, p_loser)
  on conflict do nothing;
  perform 1 from pool_scores where pool_id = p_pool and item_id in (p_winner, p_loser)
   order by item_id for update;
  select score, matches into ws, wm from pool_scores where pool_id = p_pool and item_id = p_winner;
  select score, matches into ls, lm from pool_scores where pool_id = p_pool and item_id = p_loser;

  k     := round((elo_item_k(wm) + elo_item_k(lm)) / 2.0);
  delta := greatest(1, round(k * (1 - 1 / (1 + power(10::numeric, (ls - ws) / 400.0))))::integer);

  update pool_scores set score = score + delta, matches = matches + 1, wins = wins + 1
   where pool_id = p_pool and item_id = p_winner;
  update pool_scores set score = score - delta, matches = matches + 1
   where pool_id = p_pool and item_id = p_loser;

  winner_score := ws + delta;
  loser_score  := ls - delta;
end $$;

-- ---------------------------------------------------------------------------
-- Which pools a vote feeds (the only places to change when groups arrive)
-- ---------------------------------------------------------------------------

create or replace function public.ensure_user_pool(p_category uuid, p_user uuid)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  select id into v_id from pools where category_id = p_category and kind = 'user' and user_id = p_user;
  if v_id is null then
    insert into pools (category_id, kind, user_id) values (p_category, 'user', p_user)
    on conflict do nothing returning id into v_id;
    if v_id is null then
      select id into v_id from pools where category_id = p_category and kind = 'user' and user_id = p_user;
    end if;
  end if;
  return v_id;
end $$;

-- Pools a new vote by p_user in p_category updates (global first).
create or replace function public.pools_for_vote(p_category uuid, p_user uuid)
returns setof uuid language plpgsql set search_path = public as $$
begin
  return query select id from pools where category_id = p_category and kind = 'global';
  if p_user is not null then
    return next ensure_user_pool(p_category, p_user);
  end if;
end $$;

-- Does a vote cast by p_user count in pool p? Used by the replay; must agree with pools_for_vote().
create or replace function public.pool_counts_vote(p public.pools, p_user uuid)
returns boolean language sql stable as $$
  select case p.kind
    when 'global' then true
    when 'user'   then p.user_id = p_user
    else false end
$$;

-- ---------------------------------------------------------------------------
-- Rebuild / reset (SQL editor only: no grants to anon/authenticated)
-- ---------------------------------------------------------------------------

-- Rebuild one pool from the vote log, in vote order, with the current formula.
create or replace function public.recompute_pool(p_pool uuid)
returns integer language plpgsql set search_path = public as $$
declare
  p       pools;
  v_after bigint;
  v       record;
  n       integer := 0;
begin
  select * into p from pools where id = p_pool;
  if p.id is null then
    raise exception 'Unknown pool %', p_pool;
  end if;
  select coalesce(max(after_vote_id), 0) into v_after from score_resets where category_id = p.category_id;

  delete from pool_scores where pool_id = p.id;
  for v in
    select winner_id, loser_id from votes
     where category_id = p.category_id and id > v_after and pool_counts_vote(p, user_id)
     order by id
  loop
    perform elo_apply(p.id, v.winner_id, v.loser_id);
    n := n + 1;
  end loop;
  return n;
end $$;

-- Rebuild every pool of one category (or of all categories when null).
create or replace function public.recompute_scores(p_category_slug text default null)
returns table (category_slug text, pool_kind text, pool_count integer, votes_replayed bigint)
language plpgsql set search_path = public as $$
declare
  r   record;
  agg jsonb := '{}';
  key text;
  n   integer;
begin
  if p_category_slug is not null and not exists (select 1 from categories where slug = p_category_slug) then
    raise exception 'Unknown category %', p_category_slug;
  end if;
  -- no votes may land while scores are rebuilt
  lock table votes in exclusive mode;

  -- personal pools for everyone who voted
  insert into pools (category_id, kind, user_id)
  select distinct v.category_id, 'user', v.user_id
    from votes v join categories c on c.id = v.category_id
   where v.user_id is not null and (p_category_slug is null or c.slug = p_category_slug)
  on conflict do nothing;

  for r in
    select p.id, p.kind, c.slug from pools p join categories c on c.id = p.category_id
     where p_category_slug is null or c.slug = p_category_slug
     order by c.slug, p.kind, p.id
  loop
    n := recompute_pool(r.id);
    key := r.slug || '|' || r.kind;
    agg := jsonb_set(agg, array[key], jsonb_build_array(
      coalesce((agg -> key ->> 0)::integer, 0) + 1,
      coalesce((agg -> key ->> 1)::bigint, 0) + n));
  end loop;

  return query
    select split_part(e.key, '|', 1), split_part(e.key, '|', 2),
           (e.value ->> 0)::integer, (e.value ->> 1)::bigint
      from jsonb_each(agg) e order by 1, 2;
end $$;

-- Manual reset: every pool of the category starts again from 1000. Votes are kept, so a reset can
-- be undone by deleting its score_resets row and running recompute_scores().
create or replace function public.reset_scores(p_category_slug text)
returns text language plpgsql set search_path = public as $$
declare
  v_cat   uuid;
  v_after bigint;
begin
  select id into v_cat from categories where slug = p_category_slug;
  if v_cat is null then
    raise exception 'Unknown category %', p_category_slug;
  end if;
  lock table votes in exclusive mode;
  select coalesce(max(id), 0) into v_after from votes;
  insert into score_resets (category_id, after_vote_id) values (v_cat, v_after);
  delete from pool_scores s using pools p where p.id = s.pool_id and p.category_id = v_cat;
  return format('%s reset: votes up to #%s no longer count', p_category_slug, v_after);
end $$;

-- ---------------------------------------------------------------------------
-- Items drop their own score columns: the global score now lives in the global pool.
-- ---------------------------------------------------------------------------

drop view public.item_rankings;
drop view public.elo_invariant_violations;
drop trigger items_initial_score on public.items;
drop function public.items_force_initial_score();
drop index public.items_category_score_idx;

-- scores of votes cast before this migration are rebuilt from the vote log at the end
alter table public.items drop column score, drop column matches, drop column wins;

-- Items of a category with their score in one pool (1000 / 0 when the pool has no row yet).
create or replace function public.pool_items(p_pool uuid)
returns table (id uuid, category_id uuid, title text, subtitle text, image_url text,
               score integer, matches integer, wins integer)
language sql stable set search_path = public as $$
  select i.id, i.category_id, i.title, i.subtitle, i.image_url,
         coalesce(s.score, 1000), coalesce(s.matches, 0), coalesce(s.wins, 0)
    from pools p
    join items i on i.category_id = p.category_id and i.active
    left join pool_scores s on s.pool_id = p.id and s.item_id = i.id
   where p.id = p_pool
$$;

-- Global leaderboard (same columns as before, so the site needs no change).
create view public.item_rankings
with (security_invoker = true) as
with g as (
  select i.id, i.category_id, i.title, i.subtitle, i.image_url,
         coalesce(s.score, 1000) as score, coalesce(s.matches, 0) as matches, coalesce(s.wins, 0) as wins
    from public.items i
    join public.pools p on p.category_id = i.category_id and p.kind = 'global'
    left join public.pool_scores s on s.pool_id = p.id and s.item_id = i.id
   where i.active
), rated as (
  select id,
         rank()   over (partition by category_id order by score desc) as rnk,
         count(*) over (partition by category_id)                     as total
    from g where matches > 0
)
select g.id, g.category_id, c.slug as category_slug,
       g.title, g.subtitle, g.image_url, g.score, g.matches, g.wins,
       r.rnk as rank,
       case when r.id is null then null else public.elo_tier(r.rnk, r.total) end as tier
  from g
  join public.categories c on c.id = g.category_id
  left join rated r on r.id = g.id;

grant select on public.item_rankings to anon, authenticated;

-- Pools whose scores do not sum to zero (should always be empty).
create view public.elo_invariant_violations as
select p.id as pool_id, c.slug, p.kind, p.user_id, sum(s.score - 1000) as drift
  from public.pool_scores s
  join public.pools p on p.id = s.pool_id
  join public.categories c on c.id = p.category_id
 group by p.id, c.slug, p.kind, p.user_id
having sum(s.score - 1000) <> 0;

revoke all on public.elo_invariant_violations from anon, authenticated;

-- ---------------------------------------------------------------------------
-- RPCs used by the site (same inputs / outputs as before)
-- ---------------------------------------------------------------------------

-- Matchmaking on the global pool (keep in sync with src/lib/matchmaking.ts)
create or replace function public.get_matchup(p_category_slug text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid  uuid := auth.uid();
  v_cat  uuid;
  v_pool uuid;
  a      record;
  b      record;
  t      record;
  v_mid  uuid;
begin
  if v_uid is null then
    raise exception 'Not signed in';
  end if;

  select id into v_cat from categories where slug = p_category_slug;
  if v_cat is null then
    raise exception 'Unknown category %', p_category_slug;
  end if;
  select id into v_pool from pools where category_id = v_cat and kind = 'global';

  delete from matchups where voted_at is null and created_at < now() - interval '1 day';

  select i.* into a from pool_items(v_pool) i
   where not exists (select 1 from user_unseen u where u.user_id = v_uid and u.item_id = i.id)
   order by i.matches + random() * 3 asc limit 1;

  if a.id is not null then
    select i.* into b from pool_items(v_pool) i
     where i.id <> a.id and abs(i.score - a.score) <= 100
       and not exists (select 1 from user_unseen u where u.user_id = v_uid and u.item_id = i.id)
     order by i.matches + random() * 3 asc limit 1;

    if b.id is null then
      select n.* into b from (
        select i.* from pool_items(v_pool) i
         where i.id <> a.id
           and not exists (select 1 from user_unseen u where u.user_id = v_uid and u.item_id = i.id)
         order by abs(i.score - a.score) asc limit 3
      ) n order by random() limit 1;
    end if;
  end if;

  if a.id is null or b.id is null then
    raise exception 'Not enough items left to compare: you marked most of them as unseen';
  end if;

  if random() < 0.5 then
    t := a;
    a := b;
    b := t;
  end if;

  insert into matchups (category_id, item_a, item_b, user_id)
  values (v_cat, a.id, b.id, v_uid)
  returning id into v_mid;

  return json_build_object(
    'matchup_id', v_mid,
    'items', json_build_array(
      json_build_object('id', a.id, 'title', a.title, 'subtitle', a.subtitle,
                        'image_url', a.image_url, 'score', a.score, 'matches', a.matches),
      json_build_object('id', b.id, 'title', b.title, 'subtitle', b.subtitle,
                        'image_url', b.image_url, 'score', b.score, 'matches', b.matches)
    )
  );
end $$;

-- vote(): log the vote, then apply it to every pool it feeds. Returns the global result.
create or replace function public.vote(p_matchup_id uuid, p_winner_id uuid)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  m        public.matchups;
  v_loser  uuid;
  v_pool   uuid;
  v_global uuid;
  r        record;
  g        record;
begin
  select * into m from matchups where id = p_matchup_id for update;

  if m.id is null or v_uid is null or m.user_id is distinct from v_uid then
    raise exception 'Unknown matchup';
  end if;
  if m.voted_at is not null then
    raise exception 'Matchup already voted';
  end if;
  if m.created_at < now() - interval '1 hour' then
    raise exception 'Matchup expired';
  end if;
  if p_winner_id not in (m.item_a, m.item_b) then
    raise exception 'Winner is not part of this matchup';
  end if;

  v_loser := case when p_winner_id = m.item_a then m.item_b else m.item_a end;

  update matchups set voted_at = now() where id = m.id;
  insert into votes (matchup_id, category_id, winner_id, loser_id, user_id)
  values (m.id, m.category_id, p_winner_id, v_loser, v_uid);

  select id into v_global from pools where category_id = m.category_id and kind = 'global';
  for v_pool in select pools_for_vote(m.category_id, v_uid) loop
    select * into r from elo_apply(v_pool, p_winner_id, v_loser);
    if v_pool = v_global then
      g := r;
    end if;
  end loop;

  return json_build_object(
    'winner_id', p_winner_id, 'loser_id', v_loser, 'delta', g.delta, 'k', g.k,
    'winner_score', g.winner_score, 'loser_score', g.loser_score
  );
end $$;

-- ---------------------------------------------------------------------------
-- Security: pools and scores are read-only for clients; personal pools only for their owner
-- ---------------------------------------------------------------------------

alter table public.pools        enable row level security;
alter table public.pool_scores  enable row level security;
alter table public.score_resets enable row level security;

create policy "pools: global or own" on public.pools for select
  using (kind = 'global' or user_id = auth.uid());
create policy "pool scores: readable pools" on public.pool_scores for select
  using (exists (select 1 from public.pools p
                  where p.id = pool_id and (p.kind = 'global' or p.user_id = auth.uid())));

grant select on public.pools, public.pool_scores to anon, authenticated;

-- internal helpers: only callable by the RPCs (security definer) and the SQL editor
revoke all on function public.elo_apply(uuid, uuid, uuid)          from public, anon, authenticated;
revoke all on function public.ensure_user_pool(uuid, uuid)         from public, anon, authenticated;
revoke all on function public.pools_for_vote(uuid, uuid)           from public, anon, authenticated;
revoke all on function public.recompute_pool(uuid)                 from public, anon, authenticated;
revoke all on function public.recompute_scores(text)               from public, anon, authenticated;
revoke all on function public.reset_scores(text)                   from public, anon, authenticated;
revoke all on function public.categories_add_global_pool()         from public, anon, authenticated;
revoke all on function public.pool_items(uuid)                     from public, anon, authenticated;

revoke all on function public.get_matchup(text) from public, anon;
revoke all on function public.vote(uuid, uuid)  from public, anon;
grant execute on function public.get_matchup(text) to authenticated;
grant execute on function public.vote(uuid, uuid)  to authenticated;

-- ---------------------------------------------------------------------------
-- Build the cache from the votes cast so far
-- ---------------------------------------------------------------------------

select public.recompute_scores();
