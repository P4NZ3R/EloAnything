-- EloAnything 0002: per-user "haven't seen" list, tiers, new matchmaking.
-- Requires Supabase Auth > "Allow anonymous sign-ins" to be enabled (guest accounts).

-- ---------------------------------------------------------------------------
-- Items a user has not seen: never shown to that user again
-- ---------------------------------------------------------------------------

create table public.user_unseen (
  user_id     uuid not null references auth.users(id) on delete cascade,
  item_id     uuid not null references public.items(id),
  created_at  timestamptz not null default now(),
  primary key (user_id, item_id)
);

alter table public.user_unseen enable row level security;

create policy "own unseen: read"   on public.user_unseen for select to authenticated
  using (user_id = auth.uid());
create policy "own unseen: add"    on public.user_unseen for insert to authenticated
  with check (user_id = auth.uid());
create policy "own unseen: remove" on public.user_unseen for delete to authenticated
  using (user_id = auth.uid());

-- Matchups and votes now belong to the user who got / cast them
alter table public.matchups add column user_id uuid references auth.users(id) on delete set null;
alter table public.votes    add column user_id uuid references auth.users(id) on delete set null;

-- ---------------------------------------------------------------------------
-- Tiers (keep in sync with src/lib/tiers.ts)
-- Position = share of rated items ranked strictly above. Items with 0 matches are unrated.
--   S < 1%, A < 10%, B < 25%, C < 40%, D < 60%, E < 80%, F the rest
-- ---------------------------------------------------------------------------

create or replace function public.elo_tier(p_rank bigint, p_total bigint)
returns text language sql immutable as $$
  select case
    when (p_rank - 1)::double precision / p_total < 0.01 then 'S'
    when (p_rank - 1)::double precision / p_total < 0.10 then 'A'
    when (p_rank - 1)::double precision / p_total < 0.25 then 'B'
    when (p_rank - 1)::double precision / p_total < 0.40 then 'C'
    when (p_rank - 1)::double precision / p_total < 0.60 then 'D'
    when (p_rank - 1)::double precision / p_total < 0.80 then 'E'
    else 'F' end
$$;

create or replace view public.item_rankings
with (security_invoker = true) as
with rated as (
  select id,
         rank()   over (partition by category_id order by score desc) as rnk,
         count(*) over (partition by category_id)                     as total
    from public.items
   where active and matches > 0
)
select i.id, i.category_id, c.slug as category_slug,
       i.title, i.subtitle, i.image_url, i.score, i.matches, i.wins,
       r.rnk as rank,
       case when r.id is null then null else public.elo_tier(r.rnk, r.total) end as tier
  from public.items i
  join public.categories c on c.id = i.category_id
  left join rated r on r.id = i.id
 where i.active;

grant select on public.item_rankings to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Matchmaking (keep in sync with src/lib/matchmaking.ts)
--   A: fewest matches first (small random jitter so it is not always the same film)
--   B: within 100 ELO of A when possible (again preferring fewer matches),
--      otherwise one of the 3 closest scores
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
  v_a    public.items;
  v_b    public.items;
  v_tmp  public.items;
  v_mid  uuid;
begin
  if v_uid is null then
    raise exception 'Not signed in';
  end if;

  select id into v_cat from categories where slug = p_category_slug;
  if v_cat is null then
    raise exception 'Unknown category %', p_category_slug;
  end if;

  delete from matchups where voted_at is null and created_at < now() - interval '1 day';

  select i.* into v_a from items i
   where i.category_id = v_cat and i.active
     and not exists (select 1 from user_unseen u where u.user_id = v_uid and u.item_id = i.id)
   order by i.matches + random() * 3 asc limit 1;

  select i.* into v_b from items i
   where i.category_id = v_cat and i.active and i.id <> v_a.id
     and abs(i.score - v_a.score) <= 100
     and not exists (select 1 from user_unseen u where u.user_id = v_uid and u.item_id = i.id)
   order by i.matches + random() * 3 asc limit 1;

  if v_b.id is null then
    select n.* into v_b from (
      select i.* from items i
       where i.category_id = v_cat and i.active and i.id <> v_a.id
         and not exists (select 1 from user_unseen u where u.user_id = v_uid and u.item_id = i.id)
       order by abs(i.score - v_a.score) asc limit 3
    ) n order by random() limit 1;
  end if;

  if v_a.id is null or v_b.id is null then
    raise exception 'Not enough films left to compare: you marked most of them as unseen';
  end if;

  if random() < 0.5 then
    v_tmp := v_a;
    v_a   := v_b;
    v_b   := v_tmp;
  end if;

  insert into matchups (category_id, item_a, item_b, user_id)
  values (v_cat, v_a.id, v_b.id, v_uid)
  returning id into v_mid;

  return json_build_object(
    'matchup_id', v_mid,
    'items', json_build_array(
      json_build_object('id', v_a.id, 'title', v_a.title, 'subtitle', v_a.subtitle,
                        'image_url', v_a.image_url, 'score', v_a.score, 'matches', v_a.matches),
      json_build_object('id', v_b.id, 'title', v_b.title, 'subtitle', v_b.subtitle,
                        'image_url', v_b.image_url, 'score', v_b.score, 'matches', v_b.matches)
    )
  );
end $$;

-- vote(): same zero-sum ELO as 0001, but the matchup must belong to the caller
create or replace function public.vote(p_matchup_id uuid, p_winner_id uuid)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  m        public.matchups;
  w        public.items;
  l        public.items;
  v_loser  uuid;
  v_k      integer;
  v_exp    double precision;
  v_delta  integer;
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

  perform 1 from items where id in (p_winner_id, v_loser) order by id for update;
  select * into w from items where id = p_winner_id;
  select * into l from items where id = v_loser;

  v_k     := round((elo_item_k(w.matches) + elo_item_k(l.matches)) / 2.0);
  v_exp   := 1.0 / (1.0 + power(10.0, (l.score - w.score) / 400.0));
  v_delta := greatest(1, round(v_k * (1.0 - v_exp))::integer);

  update items set score = score + v_delta, matches = matches + 1, wins = wins + 1 where id = w.id;
  update items set score = score - v_delta, matches = matches + 1 where id = l.id;
  update matchups set voted_at = now() where id = m.id;

  insert into votes (matchup_id, winner_id, loser_id, k, delta, winner_score_before, loser_score_before, user_id)
  values (m.id, w.id, l.id, v_k, v_delta, w.score, l.score, v_uid);

  return json_build_object(
    'winner_id', w.id, 'loser_id', l.id, 'delta', v_delta, 'k', v_k,
    'winner_score', w.score + v_delta, 'loser_score', l.score - v_delta
  );
end $$;

-- Only signed-in users (guests included: they use the "authenticated" role) can play
revoke all on function public.get_matchup(text) from public, anon;
revoke all on function public.vote(uuid, uuid)  from public, anon;
grant execute on function public.get_matchup(text) to authenticated;
grant execute on function public.vote(uuid, uuid)  to authenticated;
