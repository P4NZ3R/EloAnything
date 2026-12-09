-- EloAnything 0003: TV series as a second category
insert into public.categories (slug, name) values ('series', 'Series')
on conflict (slug) do nothing;
