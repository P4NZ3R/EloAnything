-- Categories can be nested (e.g. series > anime). Each category, sub or not, is its own
-- voting pool: its items, scores and rankings are separate, so the zero-sum invariant
-- still holds per category.

alter table public.categories
  add column parent_id  uuid references public.categories(id),
  add column sort_order integer not null default 0;

alter table public.categories
  add constraint categories_not_own_parent check (parent_id is null or parent_id <> id);

create index categories_parent_idx on public.categories (parent_id);

update public.categories set name = 'TV Series', sort_order = 1 where slug = 'series';
