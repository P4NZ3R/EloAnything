-- Group rankings: the matches an item needs before it gets a rank / tier grow with the group.
--   min = rank_min_matches_group (now "per member") x current members, at least the per-member value.
--   A 2-member group with the default 3 needs 6 matches, a 10-member group 30.

update public.settings
   set value = 3,
       note  = 'Matches an item needs in a group pool before it gets a rank and tier, per group member'
 where key = 'rank_min_matches_group';

create or replace view public.group_item_rankings
with (security_invoker = true) as
with gp as (
  select p.id as pool_id, p.group_id, p.category_id,
         (public.setting('rank_min_matches_group')
          * greatest(1, (select count(*) from public.group_members gm where gm.group_id = p.group_id)))::integer
           as min_matches
    from public.pools p where p.kind = 'group'
), m as (
  select gp.group_id, gp.min_matches, i.id, i.category_id, i.title, i.subtitle, i.image_url,
         coalesce(s.score, 1000) as score, coalesce(s.matches, 0) as matches, coalesce(s.wins, 0) as wins
    from gp
    join public.items i on i.category_id = gp.category_id and i.active
    left join public.pool_scores s on s.pool_id = gp.pool_id and s.item_id = i.id
), rated as (
  select group_id, id,
         rank()   over (partition by group_id, category_id order by score desc) as rnk,
         count(*) over (partition by group_id, category_id)                     as total
    from m where matches >= min_matches
)
select m.group_id, m.id, m.category_id, c.slug as category_slug,
       m.title, m.subtitle, m.image_url, m.score, m.matches, m.wins,
       r.rnk as rank,
       case when r.id is null then null else public.elo_tier(r.rnk, r.total) end as tier,
       m.min_matches,
       null::integer as prev_rank,
       null::date    as prev_day
  from m
  join public.categories c on c.id = m.category_id
  left join rated r on r.group_id = m.group_id and r.id = m.id;
