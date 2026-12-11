-- 1. The day changes at midnight Italian time (Europe/Rome, summer time included) instead of UTC:
--    daily duels, grids, coins, streaks, rank arrows and score history all use utc_today() (name kept).
-- 2. ELO: one constant K (setting elo_k, 24) and a tunable scale (elo_scale, 200 instead of 400: the score gap
--    weighs twice as much). Ends with recompute_scores(): every pool is replayed with the new formula.
--    After changing elo_k or elo_scale, run select public.recompute_scores(); by hand.
-- 3. Matchmaking by recent form: B is looked for around A's score + a shift from A's win rate over its last
--    form_window global matches: shift = (win rate - 50%) * 2 * form_max_shift (80% of 20 -> +90).
--    Keep in sync with src/lib/elo.ts and src/lib/matchmaking.ts.

insert into public.settings (key, value, note) values
  ('elo_k',            24,  'K of every match (run select recompute_scores() after changing it)'),
  ('elo_scale',        200, 'ELO scale: a gap of this many points = 10x odds; lower = the gap matters more (recompute after changing)'),
  ('match_range',      100, 'Matchmaking: B within this many points of the target score when possible'),
  ('match_fallback',   3,   'Matchmaking: else B is one of this many closest to the target'),
  ('match_jitter',     3,   'Matchmaking: random jitter added to match counts when ordering candidates'),
  ('form_window',      20,  'Recent form: last N global matches of an item'),
  ('form_min_matches', 5,   'Recent form: matches needed before the form shifts the target'),
  ('form_max_shift',   150, 'Recent form: target shift at 100% (or 0%) wins, in points')
on conflict (key) do nothing;

create or replace function public.utc_today()
returns date language sql stable as $$ select (now() at time zone 'Europe/Rome')::date $$;

-- ---------------------------------------------------------------------------
-- ELO (keep in sync with src/lib/elo.ts): delta = max(1, round(K * (1 - E_winner))),
-- E_winner = 1 / (1 + 10^((loser - winner) / scale))
-- ---------------------------------------------------------------------------
create or replace function public.elo_apply(
  p_pool uuid, p_winner uuid, p_loser uuid,
  out k integer, out delta integer, out winner_score integer, out loser_score integer)
language plpgsql
set search_path = public
as $$
declare
  ws integer; ls integer;
begin
  insert into pool_scores (pool_id, item_id) values (p_pool, p_winner), (p_pool, p_loser)
  on conflict do nothing;
  perform 1 from pool_scores where pool_id = p_pool and item_id in (p_winner, p_loser)
   order by item_id for update;
  select score into ws from pool_scores where pool_id = p_pool and item_id = p_winner;
  select score into ls from pool_scores where pool_id = p_pool and item_id = p_loser;

  k     := setting('elo_k');
  delta := greatest(1, round(k * (1 - 1 / (1 + power(10::numeric, (ls - ws) / setting('elo_scale')::numeric))))::integer);

  update pool_scores set score = score + delta, matches = matches + 1, wins = wins + 1
   where pool_id = p_pool and item_id = p_winner;
  update pool_scores set score = score - delta, matches = matches + 1
   where pool_id = p_pool and item_id = p_loser;

  winner_score := ws + delta;
  loser_score  := ls - delta;
end $$;

-- ---------------------------------------------------------------------------
-- Recent form: shift of the opponent's target score from an item's last form_window votes (all users)
-- ---------------------------------------------------------------------------
create index if not exists votes_winner_idx on public.votes (winner_id, id);
create index if not exists votes_loser_idx  on public.votes (loser_id, id);

create or replace function public.form_shift(p_item uuid)
returns integer language sql stable set search_path = public as $$
  with recent as (
    select x.won from (
      (select true as won, id from votes where winner_id = p_item order by id desc limit setting('form_window'))
      union all
      (select false, id from votes where loser_id = p_item order by id desc limit setting('form_window'))
    ) x order by x.id desc limit setting('form_window')
  )
  select case when count(*) < setting('form_min_matches') then 0
              else round((count(*) filter (where won)::numeric / count(*) - 0.5) * 2 * setting('form_max_shift'))::integer
         end
    from recent
$$;

-- ---------------------------------------------------------------------------
-- Matchmaking (keep in sync with src/lib/matchmaking.ts)
--   Candidates: seen items (grid or voted), never "not seen" (vote_seen_only = 0: every item, seen first).
--   A: unranked first, then fewest matches (+ jitter).
--   B: never a pair the user voted; target = A.score + form_shift(A); within match_range of the target
--      (same ordering), else one of the match_fallback closest to the target. No opponent left: next A.
-- ---------------------------------------------------------------------------
create or replace function public.get_matchup(p_category_slug text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_cat    uuid;
  v_pool   uuid;
  v_min    integer := setting('rank_min_matches_global');
  v_range  integer := setting('match_range');
  v_near   integer := setting('match_fallback');
  v_jitter integer := setting('match_jitter');
  v_target integer;
  v_done   uuid[];
  v_known  uuid[];
  v_items  public.matchup_item[];
  a        record;
  b        record;
  t        record;
  v_mid    uuid;
begin
  if v_uid is null then
    raise exception 'Not signed in';
  end if;

  select id into v_cat from categories where slug = p_category_slug and not is_container;
  if v_cat is null then
    raise exception 'Unknown category %', p_category_slug;
  end if;
  select id into v_pool from pools where category_id = v_cat and kind = 'global';

  delete from matchups where voted_at is null and created_at < now() - interval '1 day';

  -- seen = ticked in a grid, or voted (any time)
  select coalesce(array_agg(distinct x.id), '{}') into v_known
    from (select item_id as id from user_seen where user_id = v_uid
          union all
          select unnest(array[v.winner_id, v.loser_id]) from votes v where v.user_id = v_uid and v.category_id = v_cat) x;

  select coalesce(array_agg(row(i.id, i.title, i.subtitle, i.image_url, i.score, i.matches,
                                i.id = any(v_known))::public.matchup_item), '{}')
    into v_items
    from pool_items(v_pool) i
   where not exists (select 1 from user_unseen u where u.user_id = v_uid and u.item_id = i.id)
     and (setting('vote_seen_only') = 0 or i.id = any(v_known));

  if cardinality(v_items) < 2 then
    raise exception 'No new pairs left: you have compared every item you have seen';
  end if;

  for a in select i.* from unnest(v_items) i
            order by (not i.seen), (i.matches >= v_min), i.matches + random() * v_jitter loop
    v_done   := voted_opponents(v_uid, v_cat, a.id);
    v_target := a.score + form_shift(a.id);

    select i.* into b from unnest(v_items) i
     where i.id <> a.id and i.id <> all(v_done) and abs(i.score - v_target) <= v_range
     order by (not i.seen), (i.matches >= v_min), i.matches + random() * v_jitter limit 1;

    if b.id is null then
      select n.* into b from (
        select i.* from unnest(v_items) i
         where i.id <> a.id and i.id <> all(v_done)
         order by abs(i.score - v_target) asc limit v_near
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

revoke all on function public.form_shift(uuid) from public, anon, authenticated;

-- every pool again with K 24 / scale 200
select public.recompute_scores();
