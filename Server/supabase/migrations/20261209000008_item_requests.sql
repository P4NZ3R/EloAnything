-- User requests to add an item (film / TV series).
--   The site searches Wikipedia in the browser and sends the chosen Wikidata id to request_item(qid).
--   The server re-checks everything itself (never trusts the client):
--     * the Wikidata item has an English Wikipedia article,
--     * the article's short description says film or TV series (same rules as kindFromDescription() in
--       scripts/lib/wiki.mjs and src/lib/wikiSearch.ts: keep in sync),
--     * it is not already in the list (any category).
--   Valid -> inserted right away (starts at 1000, unranked, so matchmaking shows it first).
--   Email accounts only, item_requests_per_day per user. Every request is logged in item_requests.
--   HTTP goes through wiki_fetch() (Postgres "http" extension, Supabase); tests replace that function.

insert into public.settings (key, value, note) values
  ('item_requests_per_day', 5, 'Item requests one user can make per 24 hours');

do $$
begin
  create extension if not exists http with schema extensions;
exception when others then
  raise notice 'http extension not available (local tests): wiki_fetch() will fail until it is';
end $$;

create table public.item_requests (
  id          bigint generated always as identity primary key,
  user_id     uuid references auth.users (id) on delete set null,
  qid         text not null,
  status      text not null check (status in ('added', 'duplicate', 'rejected')),
  reason      text,
  item_id     uuid references public.items (id),
  created_at  timestamptz not null default now()
);
create index item_requests_user_idx on public.item_requests (user_id, created_at);

alter table public.item_requests enable row level security;
create policy "item requests: own" on public.item_requests for select using (user_id = auth.uid());
revoke all on public.item_requests from anon, authenticated;
grant select on public.item_requests to authenticated;

-- GET a Wikimedia JSON API. Descriptive User-Agent as Wikimedia asks. Runs only inside request_item().
create or replace function public.wiki_fetch(p_url text)
returns jsonb language plpgsql set search_path = public, extensions as $$
declare
  v_status integer;
  v_body   text;
begin
  execute $q$
    select status, content
      from extensions.http((
        'GET', $1,
        array[extensions.http_header('User-Agent', 'EloAnything/1.0 (https://eloanything.netlify.app; item requests)')],
        null, null)::extensions.http_request)
  $q$ into v_status, v_body using p_url;
  if v_status <> 200 then
    raise exception 'Wikipedia did not answer (HTTP %), try again later', v_status;
  end if;
  return v_body::jsonb;
end $$;

-- film / series / franchise / null from a Wikipedia short description (mirror of kindFromDescription)
create or replace function public.wiki_kind(p_desc text)
returns text language sql immutable as $$
  select case
    when p_desc ~* '(television film|\mtv film|anime film|animated film)' then 'film'
    when p_desc ~* '(film series|franchise|trilogy|series of films)' then 'franchise'
    when p_desc ~* '(television|\mtv\M|miniseries|sitcom|anime|web series|streaming)' then 'series'
    when p_desc ~* '(soundtrack|album|\msong\M|manga|comic|novel|\mbook\M|video game|character|episode|season)' then null
    when p_desc ~* '\mseries\M' then 'series'
    when p_desc ~* '(\mfilm\M|\mmovie\M)' then 'film'
    else null end
$$;

create or replace function public.request_item(p_qid text)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_uid    uuid := auth.uid();
  v_qid    text := upper(btrim(coalesce(p_qid, '')));
  v_entity jsonb;
  v_page   jsonb;
  v_wiki   text;
  v_path   text;
  v_desc   text;
  v_kind   text;
  v_title  text;
  v_year   text;
  v_image  text;
  v_cat    uuid;
  v_item   uuid;
  v_dup    record;

  -- log + answer in one place
  reject_reason text;
begin
  if v_uid is null or coalesce((select is_anonymous from auth.users where id = v_uid), true) then
    raise exception 'Suggesting items needs an account: add your email on the Account page first';
  end if;
  if v_qid !~ '^Q[0-9]{1,12}$' then
    raise exception 'Not a Wikidata id';
  end if;
  if (select count(*) from item_requests where user_id = v_uid and created_at > now() - interval '1 day')
     >= setting('item_requests_per_day') then
    raise exception 'You can suggest % items per day', setting('item_requests_per_day');
  end if;

  select i.id, i.title, c.slug into v_dup
    from items i join categories c on c.id = i.category_id where i.external_id = v_qid limit 1;
  if v_dup.id is not null then
    insert into item_requests (user_id, qid, status, reason, item_id) values (v_uid, v_qid, 'duplicate', null, v_dup.id);
    return json_build_object('status', 'duplicate', 'title', v_dup.title, 'category', v_dup.slug);
  end if;

  v_entity := wiki_fetch('https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&languages=en'
                         || '&props=labels%7Csitelinks%2Furls%7Cclaims&sitefilter=enwiki&ids=' || v_qid) -> 'entities' -> v_qid;
  v_wiki := v_entity -> 'sitelinks' -> 'enwiki' ->> 'title';
  -- the article URL is already percent-encoded ("Romeo_%2B_Juliet"): reuse its path as the title parameter
  v_path := regexp_replace(v_entity -> 'sitelinks' -> 'enwiki' ->> 'url', '^.*/wiki/', '');
  if v_entity is null or v_entity ? 'missing' then
    reject_reason := 'Not found on Wikidata';
  elsif v_wiki is null then
    reject_reason := 'It has no English Wikipedia article';
  else
    v_page := wiki_fetch('https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&redirects=1'
                         || '&prop=description%7Cpageimages&piprop=thumbnail&pithumbsize=500&pilicense=any&titles='
                         || v_path) -> 'query' -> 'pages' -> 0;
    v_desc := coalesce(v_page ->> 'description', '');
    v_kind := wiki_kind(v_desc);
    if v_kind is null or v_kind not in ('film', 'series') then
      reject_reason := format('Wikipedia describes it as “%s”, not a film or TV series', nullif(v_desc, ''));
    end if;
  end if;

  if reject_reason is not null then
    insert into item_requests (user_id, qid, status, reason) values (v_uid, v_qid, 'rejected', reject_reason);
    return json_build_object('status', 'rejected', 'reason', reject_reason);
  end if;

  v_title := coalesce(v_entity -> 'labels' -> 'en' ->> 'value', regexp_replace(v_wiki, '\s*\([^)]*\)\s*$', ''));
  -- year: series start (P580) first, films publication (P577) first
  select substr(min(c -> 'mainsnak' -> 'datavalue' -> 'value' ->> 'time'), 2, 4) into v_year
    from jsonb_array_elements(coalesce(v_entity -> 'claims' -> (case when v_kind = 'series' then 'P580' else 'P577' end), '[]')) c;
  if v_year is null then
    select substr(min(c -> 'mainsnak' -> 'datavalue' -> 'value' ->> 'time'), 2, 4) into v_year
      from jsonb_array_elements(coalesce(v_entity -> 'claims' -> (case when v_kind = 'series' then 'P577' else 'P580' end), '[]')) c;
  end if;
  v_image := split_part(v_page -> 'thumbnail' ->> 'source', '?', 1);
  select id into v_cat from categories where slug = case when v_kind = 'series' then 'series' else 'films' end;

  insert into items (category_id, title, subtitle, image_url, external_id)
  values (v_cat, v_title, v_year, nullif(v_image, ''), v_qid)
  on conflict (category_id, external_id) do nothing
  returning id into v_item;
  if v_item is null then -- added by someone else a moment ago
    select id into v_item from items where external_id = v_qid limit 1;
    insert into item_requests (user_id, qid, status, item_id) values (v_uid, v_qid, 'duplicate', v_item);
    return json_build_object('status', 'duplicate', 'title', v_title,
                             'category', case when v_kind = 'series' then 'series' else 'films' end);
  end if;

  insert into item_requests (user_id, qid, status, item_id) values (v_uid, v_qid, 'added', v_item);
  return json_build_object('status', 'added', 'title', v_title, 'subtitle', v_year,
                           'category', case when v_kind = 'series' then 'series' else 'films' end);
end $$;

revoke all on function public.wiki_fetch(text)    from public, anon, authenticated;
revoke all on function public.request_item(text)  from public, anon;
grant execute on function public.request_item(text) to authenticated;
