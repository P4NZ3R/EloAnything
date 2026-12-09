-- Rank movement arrows (global rankings).
--   The first vote of each UTC day in a category saves that category's global ranks (= the ranks at midnight,
--   nothing changed since). item_rankings compares the current rank with the latest snapshot from before today
--   (normally the start of yesterday): prev_rank / prev_day. prev_day set + prev_rank null = newly ranked.
--   No scheduled job; snapshots older than 8 days are pruned on the way.

create table public.rank_snapshot_days (
  day         date not null,
  category_id uuid not null references public.categories (id) on delete cascade,
  primary key (day, category_id)
);

create table public.rank_snapshots (
  day         date    not null,
  category_id uuid    not null references public.categories (id) on delete cascade,
  item_id     uuid    not null references public.items (id) on delete cascade,
  rank        integer not null,
  primary key (day, category_id, item_id),
  foreign key (day, category_id) references public.rank_snapshot_days (day, category_id) on delete cascade
);

alter table public.rank_snapshot_days enable row level security;
alter table public.rank_snapshots     enable row level security;
create policy "rank snapshot days: readable" on public.rank_snapshot_days for select using (true);
create policy "rank snapshots: readable"     on public.rank_snapshots     for select using (true);
revoke all on public.rank_snapshot_days, public.rank_snapshots from anon, authenticated;
grant select on public.rank_snapshot_days, public.rank_snapshots to anon, authenticated;

create or replace function public.snapshot_ranks(p_category uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_day date := utc_today();
begin
  if exists (select 1 from rank_snapshot_days where day = v_day and category_id = p_category) then
    return;
  end if;
  insert into rank_snapshot_days (day, category_id) values (v_day, p_category)
  on conflict do nothing;
  if not found then
    return; -- another vote took the snapshot at the same moment
  end if;
  insert into rank_snapshots (day, category_id, item_id, rank)
  select v_day, p_category, r.id, r.rank from item_rankings r
   where r.category_id = p_category and r.rank is not null;
  delete from rank_snapshot_days where day < v_day - 8;
end $$;

-- AFTER INSERT on votes runs before cast_vote applies the scores, so the snapshot holds the pre-vote ranks.
create or replace function public.votes_snapshot_ranks()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform snapshot_ranks(new.category_id);
  return new;
end $$;

create trigger votes_snapshot_ranks after insert on public.votes
  for each row execute function public.votes_snapshot_ranks();

revoke all on function public.snapshot_ranks(uuid)     from public, anon, authenticated;
revoke all on function public.votes_snapshot_ranks()   from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Rankings with prev_rank / prev_day (appended columns)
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
), prev as (
  select d.category_id, max(d.day) as day
    from public.rank_snapshot_days d
   where d.day < public.utc_today()
   group by d.category_id
)
select g.id, g.category_id, c.slug as category_slug,
       g.title, g.subtitle, g.image_url, g.score, g.matches, g.wins,
       r.rnk as rank,
       case when r.id is null then null else public.elo_tier(r.rnk, r.total) end as tier,
       public.setting('rank_min_matches_global') as min_matches,
       rs.rank as prev_rank,
       pv.day  as prev_day
  from g
  join public.categories c on c.id = g.category_id
  left join rated r on r.id = g.id
  left join prev pv on pv.category_id = g.category_id
  left join public.rank_snapshots rs
         on rs.day = pv.day and rs.category_id = g.category_id and rs.item_id = g.id;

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
       public.setting('rank_min_matches_user') as min_matches,
       null::integer as prev_rank,  -- no arrows on personal boards (they only move when you vote)
       null::date    as prev_day
  from m
  join public.categories c on c.id = m.category_id
  left join rated r on r.id = m.id;
