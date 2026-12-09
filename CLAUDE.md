# EloAnything

Pairwise voting website: the user is shown two items from a category and picks one.
Every item has an ELO score; the first category is **films**, more subjects come later.

## Stack

- **Frontend:** React + Vite + TypeScript (SPA), `react-router-dom`. Must work on desktop and mobile.
- **Database:** Supabase (Postgres). Schema lives in `Server/supabase/migrations/<timestamp>_<name>.sql`
  (+ `Server/supabase/config.toml`). The Supabase GitHub integration (working directory `Server`) applies new
  migrations to production on push to `main`.
- **Hosting:** Netlify (static build of `dist/`, SPA redirect in `netlify.toml`).
- **Item import:** a curated title list (`data/titles.csv`) matched to Wikipedia/Wikidata with posters, via
  `scripts/import-list.mjs`; `scripts/import-films.mjs` can also pull the most widespread films from Wikidata.
  No account or API key needed; DB inserts use the service-role key and run locally.

## Commands

- `npm run dev` – local dev server (http://localhost:5173)
- `npm run build` – type-check + production build into `dist/`
- `npm test` – unit tests (vitest), includes the ELO zero-sum invariant
- `npm run import:films -- --limit 300` – import the most widespread films from Wikidata with Wikipedia posters (`--dry-run` to preview without Supabase)
- `npm run import:list` – match `data/titles.csv` (CSV `Title,Type,Year`; Type = Film/Series, Year optional) to Wikidata, fetch posters, write `src/data/seed.json` (demo data) and `data/match-report.md` (rows to check); add `--supabase` to also insert into the DB
- `npm run db:seed` – insert the items of `src/data/seed.json` into Supabase (new items only, scores untouched)
- `npm run posters:backfill` – find Wikipedia posters for items that have none

Without `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` the app runs in **mock mode**
(`src/lib/mockApi.ts`, items from `src/data/seed.json`, votes in localStorage) so the UI can be developed offline.

Categories: `films` and `series` (`src/lib/categories.ts` + `public.categories`). Categories can be nested
(`parent` in TS, `parent_id` in SQL): every category, top-level or sub, is a **separate voting pool** with its own
scores and ranking. The UI shows top-level tabs and, when the selected one has children, a row of subcategory tabs.
To add items, append rows to
`data/titles.csv` and rerun `npm run import:list` (existing demo votes are kept; new items start at 1000).

## ELO rules (do not break these)

- A new item always starts at **1000** (enforced by a DB trigger).
- **Zero-sum invariant:** `sum(score) == count(items) * 1000` per category, always.
  - Each match uses ONE K for both items: `K_match = round((K(a.matches) + K(b.matches)) / 2)`.
  - Per-item K (dynamic): `< 10` matches → 48, `< 30` → 32, otherwise 16.
  - `delta = max(1, round(K_match * (1 - E_winner)))`, winner `+delta`, loser `-delta` (integers, no drift).
  - Deleting an item would break the invariant: never hard-delete scored items; deactivate instead (`active = false`).
- ELO is computed **server-side only**, in the Postgres function `public.vote()`. Clients cannot write
  `items` directly (RLS). The TS copy in `src/lib/elo.ts` exists for mock mode and tests and must stay
  in sync with the SQL.
- A vote must reference a **matchup** issued by `public.get_matchup()` to the same user; each matchup
  can be voted once and expires after 1 hour. This stops clients voting arbitrary pairs or replaying votes.

## Matchmaking (`get_matchup()` in SQL, `src/lib/matchmaking.ts` in TS: keep in sync)

- Item A: fewest `matches` first (newly added items get priority), with a small random jitter.
- Item B: within **100 ELO** of A when possible (again fewest matches first), else one of the 3 closest.
- Items in the user's `user_unseen` list are never picked.

## Tiers (`elo_tier()` / `item_rankings` view in SQL, `src/lib/tiers.ts` in TS: keep in sync)

Share of rated items strictly above: S < 1%, A < 10%, B < 25%, C < 40%, D < 60%, E < 80%, F rest.
Ties share rank (and tier). Items with 0 matches have no tier ("Not ranked yet").

## Accounts and skipping

- Every visitor gets a Supabase **anonymous (guest) session** automatically; they can attach an email
  (`updateUser`) to keep it, or log in elsewhere with a magic link. RPCs require a session.
- "Not seen" on an item stores it in `user_unseen` (RLS: own rows only). There is no "skip this pair" option: the user must pick one or mark an item as not seen.

## Images

Posters come from **Wikipedia's REST API** (lead image of the film article), film data from **Wikidata** (`external_id` = Wikidata id, e.g. `Q25188`). Both are public APIs: send a descriptive User-Agent (`WIKI_USER_AGENT`) and keep requests throttled. Never scrape sites whose terms forbid it (IMDb, Letterboxd, ...). Shared helpers: `scripts/lib/wiki.mjs`.

## Conventions

- TypeScript strict; small components in `src/components`, pages in `src/pages`, data access only in `src/lib`.
- All DB access from the UI goes through `src/lib/api.ts` (the `Api` interface).
- The public Supabase URL + publishable key for production builds are in `netlify.toml` ([build.environment]).
- Secrets live in `.env` (git-ignored). Only `VITE_*` vars reach the browser; never expose the
  service-role key to the frontend.
- Keep the Wikidata/Wikipedia attribution visible in the footer.
- New schema changes = a new migration file with a later timestamp; never edit an applied one.
  SQL changes that mirror TS logic (ELO, matchmaking, tiers) must change the TS copy in the same commit.

## Git

- You may read git (status, log, diff) and commit locally when asked.
- **Never push** (`git push` in any form) and never change remotes. The user pushes manually.
