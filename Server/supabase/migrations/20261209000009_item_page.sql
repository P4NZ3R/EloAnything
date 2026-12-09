-- Item page (/item/:id): one RPC with everything the page shows.
--   * item_score_history: global score of every rated item at the start of each UTC day, written by the same
--     first-vote-of-the-day snapshot as the rank arrows (no scheduled job). Kept for good (small rows).
--     Note: recompute_scores() (formula change) does not rewrite past history points.
--   * item_page(id): item info, global rank / tier / record (+ total ranked), the caller's personal and group
--     ranks, and the score history. Security definer (guests can open it): personal rows come from
--     my_item_rankings (auth.uid() inside), group rows are filtered to the caller's groups explicitly.

create table public.item_score_history (
  day         date    not null,
  category_id uuid    not null references public.categories (id) on delete cascade,
  item_id     uuid    not null references public.items (id) on delete cascade,
  score       integer not null,
  matches     integer not null,
  primary key (item_id, day)
);

alter table public.item_score_history enable row level security;
create policy "item score history: readable" on public.item_score_history for select using (true);
revoke all on public.item_score_history from anon, authenticated;
grant select on public.item_score_history to anon, authenticated;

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
  insert into item_score_history (day, category_id, item_id, score, matches)
  select v_day, p_category, s.item_id, s.score, s.matches
    from pool_scores s join pools p on p.id = s.pool_id
   where p.category_id = p_category and p.kind = 'global' and s.matches > 0
  on conflict do nothing;
  delete from rank_snapshot_days where day < v_day - 8;
end $$;
revoke all on function public.snapshot_ranks(uuid) from public, anon, authenticated;

create or replace function public.item_page(p_item uuid)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'id', i.id, 'title', i.title, 'subtitle', i.subtitle, 'image_url', i.image_url,
    'external_id', i.external_id, 'category_slug', c.slug, 'active', i.active,
    'global', (select json_build_object('score', r.score, 'matches', r.matches, 'wins', r.wins, 'rank', r.rank,
                                        'tier', r.tier, 'min_matches', r.min_matches, 'prev_rank', r.prev_rank,
                                        'prev_day', r.prev_day,
                                        'ranked', (select count(*) from item_rankings x
                                                    where x.category_id = i.category_id and x.rank is not null))
                 from item_rankings r where r.id = i.id),
    'mine', case when auth.uid() is not null then
              (select json_build_object('score', r.score, 'matches', r.matches, 'wins', r.wins, 'rank', r.rank,
                                        'tier', r.tier, 'min_matches', r.min_matches)
                 from my_item_rankings r where r.id = i.id and r.matches > 0) end,
    'groups', coalesce((select json_agg(json_build_object('group_id', g.id, 'name', g.name, 'score', r.score,
                                                          'matches', r.matches, 'wins', r.wins, 'rank', r.rank,
                                                          'tier', r.tier, 'min_matches', r.min_matches)
                                        order by g.name)
                          from group_item_rankings r join groups g on g.id = r.group_id
                         where r.id = i.id
                           and r.group_id in (select m.group_id from group_members m where m.user_id = auth.uid())), '[]'),
    'history', coalesce((select json_agg(json_build_object('day', h.day, 'score', h.score, 'matches', h.matches)
                                         order by h.day)
                           from item_score_history h where h.item_id = i.id), '[]'))
    from items i join categories c on c.id = i.category_id
   where i.id = p_item
$$;

grant execute on function public.item_page(uuid) to anon, authenticated;
