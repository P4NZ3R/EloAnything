-- Ranking rules:
--   * settings table (edit values in the SQL editor, no deploy needed)
--   * an item is "Not ranked yet" until it has rank_min_matches_* matches in that pool
--   * Tier S = top 2% (was 1%)
--   * matchmaking never offers a pair the user already voted (since the category's last reset),
--     and unranked items come first
-- Mirrors: src/lib/tiers.ts (tiers, thresholds), src/lib/matchmaking.ts (pairing).

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
create table public.settings (
  key   text primary key,
  value integer not null,
  note  text
);

insert into public.settings (key, value, note) values
  ('rank_min_matches_global', 10, 'Matches an item needs in the global pool before it gets a rank and tier'),
  ('rank_min_matches_user',    3, 'Matches an item needs in a personal pool before it gets a rank and tier');

alter table public.settings enable row level security;
create policy "settings: readable" on public.settings for select using (true);
revoke all on public.settings from anon, authenticated;
grant select on public.settings to anon, authenticated;

create or replace function public.setting(p_key text)
returns integer language sql stable set search_path = public as $$
  select value from settings where key = p_key
$$;

-- ---------------------------------------------------------------------------
-- Tiers: S is now the top 2%
-- ---------------------------------------------------------------------------
create or replace function public.elo_tier(p_rank bigint, p_total bigint)
returns text language sql immutable as $$
  select case
    when (p_rank - 1)::double precision / p_total < 0.02 then 'S'
    when (p_rank - 1)::double precision / p_total < 0.10 then 'A'
    when (p_rank - 1)::double precision / p_total < 0.25 then 'B'
    when (p_rank - 1)::double precision / p_total < 0.40 then 'C'
    when (p_rank - 1)::double precision / p_total < 0.60 then 'D'
    when (p_rank - 1)::double precision / p_total < 0.80 then 'E'
    else 'F' end
$$;

-- ---------------------------------------------------------------------------
-- Rankings: rated = enough matches. New last column min_matches (for "3 / 10 matches" in the UI).
-- ---------------------------------------------------------------------------
create or replace view public.item_rankings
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
    from g where matches >= public.setting('rank_min_matches_global')
)
select g.id, g.category_id, c.slug as category_slug,
       g.title, g.subtitle, g.image_url, g.score, g.matches, g.wins,
       r.rnk as rank,
       case when r.id is null then null else public.elo_tier(r.rnk, r.total) end as tier,
       public.setting('rank_min_matches_global') as min_matches
  from g
  join public.categories c on c.id = g.category_id
  left join rated r on r.id = g.id;

create or replace view public.my_item_rankings
with (security_invoker = true) as
with m as (
  select i.id, i.category_id, i.title, i.subtitle, i.image_url,
         coalesce(s.score, 1000) as score, coalesce(s.matches, 0) as matches, coalesce(s.wins, 0) as wins
    from public.items i
    left join public.pools p
           on p.category_id = i.category_id and p.kind = 'user' and p.user_id = auth.uid()
    left join public.pool_scores s on s.pool_id = p.id and s.item_id = i.id
   where i.active
     and (coalesce(s.matches, 0) > 0
          or not exists (select 1 from public.user_unseen u
                          where u.item_id = i.id and u.user_id = auth.uid()))
), rated as (
  select id,
         rank()   over (partition by category_id order by score desc) as rnk,
         count(*) over (partition by category_id)                     as total
    from m where matches >= public.setting('rank_min_matches_user')
)
select m.id, m.category_id, c.slug as category_slug,
       m.title, m.subtitle, m.image_url, m.score, m.matches, m.wins,
       r.rnk as rank,
       case when r.id is null then null else public.elo_tier(r.rnk, r.total) end as tier,
       public.setting('rank_min_matches_user') as min_matches
  from m
  join public.categories c on c.id = m.category_id
  left join rated r on r.id = m.id;

-- ---------------------------------------------------------------------------
-- Pairs already voted
-- ---------------------------------------------------------------------------
create index votes_user_pair_idx on public.votes
  (user_id, least(winner_id, loser_id), greatest(winner_id, loser_id));

-- Items the user already compared with p_item in this category since its last reset.
create or replace function public.voted_opponents(p_user uuid, p_category uuid, p_item uuid)
returns uuid[] language sql stable set search_path = public as $$
  select coalesce(array_agg(case when v.winner_id = p_item then v.loser_id else v.winner_id end), '{}')
    from votes v
   where v.user_id = p_user and v.category_id = p_category
     and p_item in (v.winner_id, v.loser_id)
     and v.id > coalesce((select max(r.after_vote_id) from score_resets r where r.category_id = p_category), 0)
$$;
revoke all on function public.voted_opponents(uuid, uuid, uuid) from public, anon, authenticated;

-- Candidate list of one get_matchup() call (held in memory, no temp table).
create type public.matchup_item as (id uuid, title text, subtitle text, image_url text, score integer, matches integer);

-- ---------------------------------------------------------------------------
-- Matchmaking (keep in sync with src/lib/matchmaking.ts)
--   A: unranked items first, then fewest matches (small random jitter)
--   B: an item A has not been compared with by this user; within 100 ELO when possible
--      (same ordering), else one of the 3 closest scores. If A has no opponent left, try the next A.
--   Items the user marked as unseen are never picked.
-- ---------------------------------------------------------------------------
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
  v_min  integer := setting('rank_min_matches_global');
  v_done uuid[];
  v_items public.matchup_item[];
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

  select coalesce(array_agg(row(i.id, i.title, i.subtitle, i.image_url, i.score, i.matches)::public.matchup_item), '{}')
    into v_items
    from pool_items(v_pool) i
   where not exists (select 1 from user_unseen u where u.user_id = v_uid and u.item_id = i.id);

  for a in select i.* from unnest(v_items) i
            order by (i.matches >= v_min), i.matches + random() * 3 loop
    v_done := voted_opponents(v_uid, v_cat, a.id);

    select i.* into b from unnest(v_items) i
     where i.id <> a.id and i.id <> all(v_done) and abs(i.score - a.score) <= 100
     order by (i.matches >= v_min), i.matches + random() * 3 limit 1;

    if b.id is null then
      select n.* into b from (
        select i.* from unnest(v_items) i
         where i.id <> a.id and i.id <> all(v_done)
         order by abs(i.score - a.score) asc limit 3
      ) n order by random() limit 1;
    end if;

    exit when b.id is not null;
  end loop;

  if a.id is null or b.id is null then
    raise exception 'No new pairs left: you have compared every item you have seen';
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

-- vote(): same as before, plus: one user can never vote the same pair twice.
-- Concurrency: the matchup row is locked (no double vote), a per-user advisory lock serialises one user's
-- votes (no duplicate pair), and elo_apply locks both score rows before reading them, so simultaneous votes
-- from different users on the same items are applied one after the other on the latest scores.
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
  if v_uid is not null then
    perform pg_advisory_xact_lock(hashtext('vote:' || v_uid::text));
  end if;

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

  if v_loser = any(voted_opponents(v_uid, m.category_id, p_winner_id)) then
    raise exception 'You already voted this pair';
  end if;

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

revoke all on function public.get_matchup(text) from public, anon;
revoke all on function public.vote(uuid, uuid)  from public, anon;
grant execute on function public.get_matchup(text) to authenticated;
grant execute on function public.vote(uuid, uuid)  to authenticated;
