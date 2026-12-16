-- 1. The daily "which have you seen?" grid shows 50 items instead of 100 (setting setup_items).
-- 2. "Review what you've seen" (Account page) lists every active item of the category, sorted by title,
--    with the current answers pre-ticked; the page adds a search box (src/components/SetupGrid.tsx).

update public.settings set value = 50 where key = 'setup_items';

create or replace function public.review_setup(p_category_slug text)
returns json language plpgsql stable security definer set search_path = public as $$
declare
  v_uid  uuid := auth.uid();
  v_cat  uuid;
begin
  if v_uid is null then
    raise exception 'Not signed in';
  end if;
  select id into v_cat from categories where slug = p_category_slug and not is_container and not hidden;
  if v_cat is null then
    raise exception 'Unknown category %', p_category_slug;
  end if;

  return (
    with voted as (
      select distinct x.id
        from votes v, unnest(array[v.winner_id, v.loser_id]) x(id)
       where v.user_id = v_uid and v.category_id = v_cat
    )
    select json_build_object('mode', 'review', 'items', coalesce(json_agg(json_build_object(
             'id', i.id, 'title', i.title, 'subtitle', i.subtitle, 'image_url', i.image_url,
             'seen', exists (select 1 from user_seen s where s.user_id = v_uid and s.item_id = i.id)
                     or (i.id in (select id from voted)
                         and not exists (select 1 from user_unseen u where u.user_id = v_uid and u.item_id = i.id)))
           order by lower(i.title), i.title, i.id), '[]'))
      from items i
     where i.category_id = v_cat and i.active
  );
end $$;

-- Saving the review grid sends every item of the category: the cap is the category's item count there.
create or replace function public.finish_setup(p_category_slug text, p_shown uuid[], p_seen uuid[],
                                               p_review boolean default false)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_uid   uuid := auth.uid();
  v_cat   uuid;
  v_max   integer;
begin
  if v_uid is null then
    raise exception 'Not signed in';
  end if;
  select id into v_cat from categories where slug = p_category_slug and not is_container and not hidden;
  if v_cat is null then
    raise exception 'Unknown category %', p_category_slug;
  end if;
  v_max := case when p_review then (select count(*) from items where category_id = v_cat and active)
                else setting('setup_items') * 3 end;
  if coalesce(array_length(p_shown, 1), 0) > v_max then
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
  if coalesce(array_length(p_shown, 1), 0) > 0 then -- "Later" pays nothing; once a day, any category
    insert into coin_log (user_id, amount, reason, ref)
    values (v_uid, setting('coins_setup'), 'setup', utc_today()::text)
    on conflict do nothing;
  end if;
  return coin_state(v_uid);
end $$;
