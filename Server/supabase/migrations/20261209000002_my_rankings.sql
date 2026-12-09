-- Personal leaderboard: the signed-in user's own pool, ranked like item_rankings.
-- Same columns as item_rankings. Rows come from auth.uid(), so each user only ever sees their own pool
-- (RLS on pools / pool_scores enforces it too). Before a user's first vote every item shows 1000 / not ranked.
-- Items the user marked "not seen" are left out unless they already have personal matches.

create view public.my_item_rankings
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
    from m where matches > 0
)
select m.id, m.category_id, c.slug as category_slug,
       m.title, m.subtitle, m.image_url, m.score, m.matches, m.wins,
       r.rnk as rank,
       case when r.id is null then null else public.elo_tier(r.rnk, r.total) end as tier
  from m
  join public.categories c on c.id = m.category_id
  left join rated r on r.id = m.id;

revoke all on public.my_item_rankings from public, anon;
grant select on public.my_item_rankings to authenticated;
