-- Categories from the database, the daily "which have you seen?" grid, votes on seen items only.
--
-- Categories: the site reads public.categories at start-up, so a category is added or renamed with SQL only (no
-- deploy). New columns: question ("Which film is better?"), seen_word ('seen' / 'played': "Not played" for games),
-- hidden (not shown to anyone until it is ready: RLS hides the row, so its tabs and boards disappear).
--   Add one:  insert into categories (slug, name, question, parent_id, sort_order, seen_word, hidden) values (...);
--   Show it:  update categories set hidden = false where slug = '...';
--
-- Daily grid: the first visit of each UTC day in a category, get_setup() offers up to setup_items (100) items the user
-- has not answered yet (not seen, not "not seen", not voted): today's daily duel items first, then the best-known
-- (most global matches). finish_setup() marks ticked = seen (user_seen), the rest = not seen (user_unseen) and pays
-- coins_setup (50) for the first grid finished each UTC day (any category). "Later" (nothing answered) pays nothing
-- and the grid comes back the next day. get_setup(slug, true) = "Show me 100 more" (any time, same coins rule).
-- review_setup() reopens the grid any time (Account page) with the current answers pre-ticked.
-- Matchmaking: with vote_seen_only = 1 (default) only items the user marked seen or voted are picked; 0 = every item
-- not marked "not seen", seen ones first. Mirror: src/lib/matchmaking.ts.
-- Load: one small request when the vote / daily page opens, one per finished grid; one row per user x item answered.

alter table public.categories
  add column question  text not null default 'Which one is better?',
  add column seen_word text not null default 'seen' check (seen_word in ('seen', 'played', 'read', 'heard', 'tried')),
  add column hidden    boolean not null default false;

update public.categories set question = 'Which film is better?'         where slug = 'films';
update public.categories set question = 'Which series is better?'       where slug = 'series';
update public.categories set question = 'Which video game is better?',  seen_word = 'played' where slug = 'videogames';
update public.categories set question = 'Which board game is better?',  seen_word = 'played' where slug = 'boardgames';

drop policy "categories are readable" on public.categories;
create policy "categories: visible" on public.categories for select using (not hidden);

insert into public.settings (key, value, note) values
  ('setup_items',    100, 'Items in the daily "which have you seen?" grid of a category'),
  ('coins_setup',     50, 'Coins for the first "which have you seen?" grid finished each UTC day (any category)'),
  ('vote_seen_only',   1, '1 = votes only use items the user marked as seen (or voted); 0 = every item not marked "not seen"');

create table public.user_seen (
  user_id    uuid not null references auth.users (id) on delete cascade,
  item_id    uuid not null references public.items (id),
  created_at timestamptz not null default now(),
  primary key (user_id, item_id)
);

create table public.category_setups (
  user_id     uuid not null references auth.users (id) on delete cascade,
  category_id uuid not null references public.categories (id),
  done_at     timestamptz not null default now(),
  primary key (user_id, category_id)
);

alter table public.user_seen       enable row level security;
alter table public.category_setups enable row level security;
create policy "user seen: own"       on public.user_seen       for select using (user_id = auth.uid());
create policy "category setups: own" on public.category_setups for select using (user_id = auth.uid());
revoke all on public.user_seen, public.category_setups from anon, authenticated;
grant select on public.user_seen, public.category_setups to authenticated;

alter table public.coin_log drop constraint coin_log_reason_check;
alter table public.coin_log add constraint coin_log_reason_check check (reason in ('daily', 'votes', 'setup'));

-- coin state + total votes and guest flag (for the "save your account" nudge)
create or replace function public.coin_state(p_user uuid)
returns json language sql stable set search_path = public as $$
  with n as (select count(*) as votes from votes where user_id = p_user)
  select json_build_object(
    'balance', coalesce((select sum(amount) from coin_log where user_id = p_user), 0),
    'daily_claimed', exists (select 1 from coin_log where user_id = p_user and reason = 'daily'
                                                    and ref = utc_today()::text),
    'votes_to_bonus', setting('coins_votes_step') - n.votes % greatest(setting('coins_votes_step'), 1),
    'votes', n.votes,
    'guest', coalesce((select is_anonymous from auth.users where id = p_user), true),
    'setup_claimed', exists (select 1 from coin_log where user_id = p_user and reason = 'setup'
                                                    and ref = utc_today()::text),
    'daily_amount', setting('coins_daily'),
    'votes_amount', setting('coins_per_votes'),
    'votes_step', setting('coins_votes_step'),
    'setup_amount', setting('coins_setup'))
    from n
$$;

-- The daily grid: {mode: 'daily', items: [...]} or null (done today, or nothing left to answer).
-- p_more = "Show me 100 more": ignores "done today".
create or replace function public.get_setup(p_category_slug text, p_more boolean default false)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_uid   uuid := auth.uid();
  v_cat   uuid;
  v_pool  uuid;
  v_day   date := utc_today();
  v_items json;
begin
  if v_uid is null then
    raise exception 'Not signed in';
  end if;
  select id into v_cat from categories where slug = p_category_slug and not is_container and not hidden;
  if v_cat is null then
    raise exception 'Unknown category %', p_category_slug;
  end if;
  if not p_more and exists (select 1 from category_setups where user_id = v_uid and category_id = v_cat
                                                         and (done_at at time zone 'Europe/Rome')::date = v_day) then
    return null;
  end if;
  select id into v_pool from pools where category_id = v_cat and kind = 'global';
  perform ensure_daily_duels(v_cat, v_day);

  with voted as (
    select x.id from votes v, unnest(array[v.winner_id, v.loser_id]) as x(id)
     where v.user_id = v_uid and v.category_id = v_cat
  ), daily as (
    select x.id from daily_duels d, unnest(array[d.item_a, d.item_b]) as x(id)
     where d.day = v_day and d.category_id = v_cat
  )
  select json_agg(json_build_object('id', x.id, 'title', x.title, 'subtitle', x.subtitle, 'image_url', x.image_url)
                  order by x.today desc, x.matches desc, x.score desc, x.title)
    into v_items
    from (select i.*, i.id in (select id from daily) as today
            from pool_items(v_pool) i
           where not exists (select 1 from user_unseen u where u.user_id = v_uid and u.item_id = i.id)
             and not exists (select 1 from user_seen s where s.user_id = v_uid and s.item_id = i.id)
             and i.id not in (select id from voted)
           order by today desc, i.matches desc, i.score desc, i.title
           limit setting('setup_items')) x;

  if v_items is null then
    return null;
  end if;
  return json_build_object('mode', 'daily', 'items', v_items);
end $$;

-- "Review what you've seen": the best-known items plus every item the user already answered, each with `seen`
-- (ticked as seen, or voted and not marked not seen). Answered with finish_setup(..., p_review => true).
create or replace function public.review_setup(p_category_slug text)
returns json language plpgsql stable security definer set search_path = public as $$
declare
  v_uid  uuid := auth.uid();
  v_cat  uuid;
  v_pool uuid;
begin
  if v_uid is null then
    raise exception 'Not signed in';
  end if;
  select id into v_cat from categories where slug = p_category_slug and not is_container and not hidden;
  if v_cat is null then
    raise exception 'Unknown category %', p_category_slug;
  end if;
  select id into v_pool from pools where category_id = v_cat and kind = 'global';

  return (
    with ranked as (
      select i.*, row_number() over (order by i.matches desc, i.score desc, i.title) as pos
        from pool_items(v_pool) i
    ), picked as (
      select r.*,
             exists (select 1 from user_unseen u where u.user_id = v_uid and u.item_id = r.id) as is_unseen,
             exists (select 1 from user_seen s where s.user_id = v_uid and s.item_id = r.id) as is_seen,
             exists (select 1 from votes v where v.user_id = v_uid and v.category_id = v_cat
                                            and r.id in (v.winner_id, v.loser_id)) as voted
        from ranked r
    )
    select json_build_object('mode', 'review', 'items', coalesce(json_agg(json_build_object(
             'id', p.id, 'title', p.title, 'subtitle', p.subtitle, 'image_url', p.image_url,
             'seen', p.is_seen or (p.voted and not p.is_unseen)) order by p.pos), '[]'))
      from (select * from picked
             where pos <= setting('setup_items') or is_seen or is_unseen
             order by pos
             limit setting('setup_items') * 3) p
  );
end $$;

-- The user's answer: p_seen = ticked items, p_shown = every item the grid showed (the rest become not seen).
-- p_review (review_setup's grid): unticking also removes "seen", and a voted item can become not seen;
-- it does not count as today's grid (no coins).
create or replace function public.finish_setup(p_category_slug text, p_shown uuid[], p_seen uuid[],
                                               p_review boolean default false)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_uid   uuid := auth.uid();
  v_cat   uuid;
begin
  if v_uid is null then
    raise exception 'Not signed in';
  end if;
  select id into v_cat from categories where slug = p_category_slug and not is_container and not hidden;
  if v_cat is null then
    raise exception 'Unknown category %', p_category_slug;
  end if;
  if coalesce(array_length(p_shown, 1), 0) > setting('setup_items') * 3 then
    raise exception 'Too many items';
  end if;

  insert into user_seen (user_id, item_id)
  select v_uid, i.id from items i
   where i.category_id = v_cat and i.id = any(p_shown) and i.id = any(coalesce(p_seen, '{}'))
  on conflict do nothing;
  insert into user_unseen (user_id, item_id)
  select v_uid, i.id from items i
   where i.category_id = v_cat and i.id = any(p_shown) and not i.id = any(coalesce(p_seen, '{}'))
     and (p_review
          or not exists (select 1 from votes v where v.user_id = v_uid and i.id in (v.winner_id, v.loser_id)))
  on conflict do nothing;

  if p_review then
    delete from user_unseen
     where user_id = v_uid and item_id = any(p_shown) and item_id = any(coalesce(p_seen, '{}'));
    delete from user_seen
     where user_id = v_uid and item_id = any(p_shown) and not item_id = any(coalesce(p_seen, '{}'));
    return coin_state(v_uid);
  end if;

  insert into category_setups (user_id, category_id) values (v_uid, v_cat)
  on conflict (user_id, category_id) do update set done_at = now();
  if coalesce(array_length(p_shown, 1), 0) > 0 then -- "Later" pays nothing; once a UTC day, any category
    insert into coin_log (user_id, amount, reason, ref)
    values (v_uid, setting('coins_setup'), 'setup', utc_today()::text)
    on conflict do nothing;
  end if;
  return coin_state(v_uid);
end $$;

-- Matchmaking: only items the user has seen (ticked or voted), unless vote_seen_only = 0 (then seen ones first).
alter type public.matchup_item add attribute seen boolean;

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
  v_known uuid[];
  v_items public.matchup_item[];
  a      record;
  b      record;
  t      record;
  v_mid  uuid;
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
            order by (not i.seen), (i.matches >= v_min), i.matches + random() * 3 loop
    v_done := voted_opponents(v_uid, v_cat, a.id);

    select i.* into b from unnest(v_items) i
     where i.id <> a.id and i.id <> all(v_done) and abs(i.score - a.score) <= 100
     order by (not i.seen), (i.matches >= v_min), i.matches + random() * 3 limit 1;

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


-- Guest merge: + seen items, setups and setup coins.
create or replace function public.merge_guest(p_token uuid)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_uid   uuid := auth.uid();
  v_guest uuid;
  v_votes integer;
begin
  if v_uid is null or coalesce((select is_anonymous from auth.users where id = v_uid), true) then
    raise exception 'Log in to an account first';
  end if;
  delete from guest_merge_tokens
   where token = p_token and created_at > now() - interval '1 day'
  returning guest_id into v_guest;
  if v_guest is null or v_guest = v_uid then
    return json_build_object('merged_votes', 0);
  end if;

  -- the same lock as vote(): none of the two users is voting meanwhile
  perform pg_advisory_xact_lock(hashtext('vote:' || v_guest::text));
  perform pg_advisory_xact_lock(hashtext('vote:' || v_uid::text));

  update votes set user_id = v_uid where user_id = v_guest;
  get diagnostics v_votes = row_count;
  update matchups set user_id = v_uid where user_id = v_guest;
  insert into user_unseen (user_id, item_id, created_at)
  select v_uid, item_id, created_at from user_unseen where user_id = v_guest
  on conflict do nothing;
  delete from user_unseen where user_id = v_guest;
  insert into daily_completions (user_id, day, category_id, completed_at)
  select v_uid, day, category_id, completed_at from daily_completions where user_id = v_guest
  on conflict do nothing;
  delete from daily_completions where user_id = v_guest;
  delete from pools where kind = 'user' and user_id = v_guest;
  insert into user_seen (user_id, item_id, created_at)
  select v_uid, item_id, created_at from user_seen where user_id = v_guest
  on conflict do nothing;
  delete from user_seen where user_id = v_guest;
  insert into category_setups (user_id, category_id, done_at)
  select v_uid, category_id, done_at from category_setups where user_id = v_guest
  on conflict do nothing;
  delete from category_setups where user_id = v_guest;
  -- grid coins: one per UTC day, whoever earned it first
  insert into coin_log (user_id, amount, reason, ref, created_at)
  select v_uid, amount, reason, ref, created_at from coin_log where user_id = v_guest and reason = 'setup'
  on conflict do nothing;
  delete from coin_log where user_id = v_guest and reason = 'setup';

  if v_votes > 0 then
    perform recompute_user_pools(v_uid);
  end if;
  return json_build_object('merged_votes', v_votes);
end $$;


revoke all on function public.get_setup(text, boolean)           from public, anon;
revoke all on function public.finish_setup(text, uuid[], uuid[], boolean) from public, anon;
revoke all on function public.review_setup(text)                 from public, anon;
grant execute on function public.get_setup(text, boolean)        to authenticated;
grant execute on function public.finish_setup(text, uuid[], uuid[], boolean) to authenticated;
grant execute on function public.review_setup(text)              to authenticated;
