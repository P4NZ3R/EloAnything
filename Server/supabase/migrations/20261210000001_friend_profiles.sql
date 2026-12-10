-- Friend profiles (/friend/:id). A friend = someone you share a group with. No privacy switch (user's choice):
-- fellow group members can always see your personal ranking.
--   * user_board(user, category): one user's personal board (items they voted on, rank / tier as in my_item_rankings).
--     Internal only.
--   * friend_profile(friend, category): one RPC with everything the page shows:
--       ranking      their personal board;
--       common       items you both voted on, both scores / ranks / tiers, biggest disagreement first;
--       suggestions  items they rank above 1000 that you have not voted on or marked "not seen" (top 20);
--       taste        duels you both voted (since the last reset, latest pick each): how many same winner.
--   * my_groups(): members now carry user_id so the UI can link to their profile.
-- Load: computed on request from pool_scores + votes (indexed by user); nothing new is stored.

create index if not exists votes_user_category_idx on public.votes (user_id, category_id, id);

create or replace function public.user_board(p_user uuid, p_category uuid)
returns table (id uuid, title text, subtitle text, image_url text, score integer, matches integer, wins integer,
               rank bigint, tier text)
language sql stable set search_path = public as $$
  with m as (
    select i.id, i.title, i.subtitle, i.image_url, s.score, s.matches, s.wins
      from pools p
      join pool_scores s on s.pool_id = p.id
      join items i on i.id = s.item_id and i.active
     where p.category_id = p_category and p.kind = 'user' and p.user_id = p_user and s.matches > 0
  ), rated as (
    select m.id, rank() over (order by m.score desc) as rnk, count(*) over () as total
      from m where m.matches >= setting('rank_min_matches_user')
  )
  select m.id, m.title, m.subtitle, m.image_url, m.score, m.matches, m.wins, r.rnk,
         case when r.id is null then null else elo_tier(r.rnk, r.total) end
    from m left join rated r on r.id = m.id
$$;
revoke all on function public.user_board(uuid, uuid) from public, anon, authenticated;

-- latest pick of one user on every pair of a category since the last reset
create or replace function public.user_pair_picks(p_user uuid, p_category uuid)
returns table (lo uuid, hi uuid, winner uuid)
language sql stable set search_path = public as $$
  select distinct on (least(v.winner_id, v.loser_id), greatest(v.winner_id, v.loser_id))
         least(v.winner_id, v.loser_id), greatest(v.winner_id, v.loser_id), v.winner_id
    from votes v
   where v.user_id = p_user and v.category_id = p_category and v.id > last_reset_vote(p_category)
   order by least(v.winner_id, v.loser_id), greatest(v.winner_id, v.loser_id), v.id desc
$$;
revoke all on function public.user_pair_picks(uuid, uuid) from public, anon, authenticated;

create or replace function public.friend_profile(p_friend uuid, p_category text)
returns json language plpgsql stable security definer set search_path = public as $$
declare
  v_me  uuid := auth.uid();
  v_cat uuid;
begin
  if v_me is null or p_friend is null or p_friend = v_me or not shares_group_with(p_friend) then
    raise exception 'You can only see people you share a group with';
  end if;
  select id into v_cat from categories where slug = p_category;
  if v_cat is null then
    raise exception 'Unknown category';
  end if;

  return (
    with theirs as materialized (select * from user_board(p_friend, v_cat)),
         mine   as materialized (select * from user_board(v_me, v_cat)),
         picks  as (select count(*) as total, count(*) filter (where a.winner = b.winner) as same
                      from user_pair_picks(v_me, v_cat) a
                      join user_pair_picks(p_friend, v_cat) b on b.lo = a.lo and b.hi = a.hi)
    select json_build_object(
      'user_id', p_friend,
      'name', coalesce((select display_name from profiles where user_id = p_friend), 'Someone'),
      'groups', coalesce((select json_agg(g.name order by g.name)
                            from groups g
                           where exists (select 1 from group_members x where x.group_id = g.id and x.user_id = v_me)
                             and exists (select 1 from group_members y where y.group_id = g.id and y.user_id = p_friend)), '[]'),
      'min_matches', setting('rank_min_matches_user'),
      'taste', (select json_build_object('same', same, 'total', total) from picks),
      'ranking', coalesce((select json_agg(json_build_object(
                             'id', t.id, 'title', t.title, 'subtitle', t.subtitle, 'image_url', t.image_url,
                             'score', t.score, 'matches', t.matches, 'wins', t.wins, 'rank', t.rank, 'tier', t.tier)
                             order by t.score desc, t.title)
                             from theirs t), '[]'),
      'common', coalesce((select json_agg(json_build_object(
                            'id', t.id, 'title', t.title, 'subtitle', t.subtitle, 'image_url', t.image_url,
                            'mine',   json_build_object('score', m.score, 'matches', m.matches, 'rank', m.rank, 'tier', m.tier),
                            'theirs', json_build_object('score', t.score, 'matches', t.matches, 'rank', t.rank, 'tier', t.tier))
                            order by abs(t.score - m.score) desc, t.title)
                            from theirs t join mine m on m.id = t.id), '[]'),
      'suggestions', coalesce((select json_agg(json_build_object(
                                 'id', s.id, 'title', s.title, 'subtitle', s.subtitle, 'image_url', s.image_url,
                                 'score', s.score, 'matches', s.matches, 'wins', s.wins, 'rank', s.rank, 'tier', s.tier)
                                 order by s.score desc, s.title)
                                 from (select t.* from theirs t
                                        where t.rank is not null and t.score > 1000
                                          and not exists (select 1 from mine m where m.id = t.id)
                                          and not exists (select 1 from user_unseen u
                                                           where u.user_id = v_me and u.item_id = t.id)
                                        order by t.score desc, t.title
                                        limit 20) s), '[]')));
end $$;

revoke all on function public.friend_profile(uuid, text) from public, anon;
grant execute on function public.friend_profile(uuid, text) to authenticated;

create or replace function public.my_groups()
returns json language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_object(
           'id', g.id, 'name', g.name, 'invite_code', g.invite_code, 'role', me.role,
           'members', (select json_agg(json_build_object('user_id', m.user_id,
                                                         'name', coalesce(p.display_name, 'Someone'),
                                                         'role', m.role, 'is_me', m.user_id = auth.uid())
                                       order by m.joined_at)
                         from group_members m left join profiles p on p.user_id = m.user_id
                        where m.group_id = g.id))
           order by g.name), '[]')
    from group_members me join groups g on g.id = me.group_id
   where me.user_id = auth.uid()
$$;
