-- EloAnything initial schema
-- Invariant: per category, sum(items.score) = count(items) * 1000 (zero-sum ELO).

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.categories (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique,
  name        text not null,
  created_at  timestamptz not null default now()
);

create table public.items (
  id           uuid primary key default gen_random_uuid(),
  category_id  uuid not null references public.categories(id),
  title        text not null,
  subtitle     text,              -- e.g. release year
  image_url    text,
  external_id  text,              -- e.g. TMDB movie id
  score        integer not null default 1000,
  matches      integer not null default 0,
  wins         integer not null default 0,
  active       boolean not null default true,  -- never hard-delete: it would break the invariant
  created_at   timestamptz not null default now(),
  unique (category_id, external_id)
);
create index items_category_score_idx on public.items (category_id, score desc);

create table public.matchups (
  id           uuid primary key default gen_random_uuid(),
  category_id  uuid not null references public.categories(id),
  item_a       uuid not null references public.items(id),
  item_b       uuid not null references public.items(id),
  created_at   timestamptz not null default now(),
  voted_at     timestamptz,
  check (item_a <> item_b)
);
create index matchups_open_idx on public.matchups (created_at) where voted_at is null;

create table public.votes (
  id                   bigint generated always as identity primary key,
  matchup_id           uuid not null unique references public.matchups(id),
  winner_id            uuid not null references public.items(id),
  loser_id             uuid not null references public.items(id),
  k                    integer not null,
  delta                integer not null,
  winner_score_before  integer not null,
  loser_score_before   integer not null,
  created_at           timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- New items always start at 1000 with no history (keeps the invariant)
-- ---------------------------------------------------------------------------

create or replace function public.items_force_initial_score()
returns trigger language plpgsql as $$
begin
  new.score   := 1000;
  new.matches := 0;
  new.wins    := 0;
  return new;
end $$;

create trigger items_initial_score
  before insert on public.items
  for each row execute function public.items_force_initial_score();

-- Block hard deletes of items (deactivate with active = false instead)
create or replace function public.items_block_delete()
returns trigger language plpgsql as $$
begin
  raise exception 'Items cannot be deleted (zero-sum invariant). Set active = false instead.';
end $$;

create trigger items_no_delete
  before delete on public.items
  for each row execute function public.items_block_delete();

-- ---------------------------------------------------------------------------
-- ELO helpers (keep in sync with src/lib/elo.ts)
-- ---------------------------------------------------------------------------

create or replace function public.elo_item_k(p_matches integer)
returns integer language sql immutable as $$
  select case when p_matches < 10 then 48
              when p_matches < 30 then 32
              else 16 end
$$;

-- ---------------------------------------------------------------------------
-- RPC: get a new matchup for a category
-- Picks item A at random (biased toward items with few matches), then item B
-- with a similar score most of the time, fully random otherwise.
-- ---------------------------------------------------------------------------

create or replace function public.get_matchup(p_category_slug text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cat  uuid;
  v_a    public.items;
  v_b    public.items;
  v_tmp  public.items;
  v_mid  uuid;
begin
  select id into v_cat from categories where slug = p_category_slug;
  if v_cat is null then
    raise exception 'Unknown category %', p_category_slug;
  end if;

  -- housekeeping: drop stale, never-voted matchups
  delete from matchups where voted_at is null and created_at < now() - interval '1 day';

  -- A: random, weighted toward items that played less
  select * into v_a from items
   where category_id = v_cat and active
   order by random() * (1 + ln(1 + matches)) asc
   limit 1;

  if v_a.id is null then
    raise exception 'Not enough items in category %', p_category_slug;
  end if;

  if random() < 0.7 then
    -- B: one of the 8 closest scores to A
    select * into v_b from (
      select * from items
       where category_id = v_cat and active and id <> v_a.id
       order by abs(score - v_a.score) asc
       limit 8
    ) near order by random() limit 1;
  else
    select * into v_b from items
     where category_id = v_cat and active and id <> v_a.id
     order by random() limit 1;
  end if;

  if v_b.id is null then
    raise exception 'Not enough items in category %', p_category_slug;
  end if;

  -- randomise left/right
  if random() < 0.5 then
    v_tmp := v_a;
    v_a   := v_b;
    v_b   := v_tmp;
  end if;

  insert into matchups (category_id, item_a, item_b)
  values (v_cat, v_a.id, v_b.id)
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

-- ---------------------------------------------------------------------------
-- RPC: vote on a matchup. Zero-sum: one K for the match, winner +delta, loser -delta.
-- ---------------------------------------------------------------------------

create or replace function public.vote(p_matchup_id uuid, p_winner_id uuid)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  m        public.matchups;
  w        public.items;
  l        public.items;
  v_loser  uuid;
  v_k      integer;
  v_exp    double precision;
  v_delta  integer;
begin
  select * into m from matchups where id = p_matchup_id for update;

  if m.id is null then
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

  -- lock both items in a stable order to avoid deadlocks
  perform 1 from items where id in (p_winner_id, v_loser) order by id for update;
  select * into w from items where id = p_winner_id;
  select * into l from items where id = v_loser;

  v_k     := round((elo_item_k(w.matches) + elo_item_k(l.matches)) / 2.0);
  v_exp   := 1.0 / (1.0 + power(10.0, (l.score - w.score) / 400.0));
  v_delta := greatest(1, round(v_k * (1.0 - v_exp))::integer);

  update items set score = score + v_delta, matches = matches + 1, wins = wins + 1
   where id = w.id;
  update items set score = score - v_delta, matches = matches + 1
   where id = l.id;
  update matchups set voted_at = now() where id = m.id;

  insert into votes (matchup_id, winner_id, loser_id, k, delta, winner_score_before, loser_score_before)
  values (m.id, w.id, l.id, v_k, v_delta, w.score, l.score);

  return json_build_object(
    'winner_id', w.id, 'loser_id', l.id, 'delta', v_delta, 'k', v_k,
    'winner_score', w.score + v_delta, 'loser_score', l.score - v_delta
  );
end $$;

-- ---------------------------------------------------------------------------
-- Invariant check (handy in the SQL editor): rows returned = broken categories
-- ---------------------------------------------------------------------------

create or replace view public.elo_invariant_violations as
select c.slug, count(i.*) as items, sum(i.score) as total, count(i.*) * 1000 as expected
  from public.categories c
  join public.items i on i.category_id = c.id
 group by c.slug
having sum(i.score) <> count(i.*) * 1000;

-- ---------------------------------------------------------------------------
-- Row Level Security: public read-only, writes only through the RPCs above
-- ---------------------------------------------------------------------------

alter table public.categories enable row level security;
alter table public.items      enable row level security;
alter table public.matchups   enable row level security;
alter table public.votes      enable row level security;

create policy "categories are readable" on public.categories for select using (true);
create policy "items are readable"      on public.items      for select using (true);
-- matchups / votes: no policies -> no direct access for anon/authenticated

revoke all on public.elo_invariant_violations from anon, authenticated;
revoke all on function public.get_matchup(text) from public;
revoke all on function public.vote(uuid, uuid)  from public;
grant execute on function public.get_matchup(text) to anon, authenticated;
grant execute on function public.vote(uuid, uuid)  to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Seed the first category
-- ---------------------------------------------------------------------------

insert into public.categories (slug, name) values ('films', 'Films');
