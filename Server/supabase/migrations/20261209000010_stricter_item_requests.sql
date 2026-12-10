-- Stricter item requests: people were accepted ("Japanese film producer", "Japanese anime director").
--   * wiki_kind(): a film/TV word directly followed by a job or a kind of organisation ("film producer",
--     "anime director", "film studio", "television channel") or "born" -> not a work. Same rule in
--     kindFromDescription() (src/lib/wikiSearch.ts, scripts/lib/wiki.mjs): keep in sync.
--   * request_item(): also rejects Wikidata items that are humans (P31 = Q5) or have a date of birth (P569).
--   * request_item(): series take their poster from TVmaze (Wikidata P8600 = TVmaze show id), because Wikipedia
--     shows a title card / logo for most series. Falls back to the Wikipedia image. Same rule in the import
--     scripts (scripts/lib/tvmaze.mjs). TVmaze data is CC BY-SA 4.0 and allows hotlinking its images.

create or replace function public.wiki_kind(p_desc text)
returns text language sql immutable as $$
  select case
    when p_desc ~* '\m(films?|movies?|television|tv|anime|animation|animated|cartoons?|series|sitcom)\s+(producers?|directors?|actors?|actress(es)?|writers?|screenwriters?|composers?|animators?|cinematographers?|editors?|critics?|journalists?|presenters?|hosts?|personality|personalities|executives?|stars?|makers?|historians?|scholars?|studios?|company|companies|distributors?|networks?|channels?|stations?|festivals?|awards?|schools?|magazines?|conventions?|genres?|industry|score|format)\M'
      or p_desc ~* '\mborn\M' then null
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
  v_tvmaze text;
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
  elsif v_entity -> 'claims' ? 'P569'
        or exists (select 1 from jsonb_array_elements(coalesce(v_entity -> 'claims' -> 'P31', '[]')) c
                    where c -> 'mainsnak' -> 'datavalue' -> 'value' ->> 'id' = 'Q5') then
    reject_reason := 'That is a person, not a film or TV series';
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
  if v_kind = 'series' then
    v_tvmaze := v_entity -> 'claims' -> 'P8600' -> 0 -> 'mainsnak' -> 'datavalue' ->> 'value';
    if v_tvmaze ~ '^[0-9]{1,9}$' then
      begin
        v_image := coalesce(wiki_fetch('https://api.tvmaze.com/shows/' || v_tvmaze) -> 'image' ->> 'original', v_image);
      exception when others then
        null; -- TVmaze down or no such show: keep the Wikipedia image
      end;
    end if;
  end if;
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

revoke all on function public.request_item(text) from public, anon;
grant execute on function public.request_item(text) to authenticated;
