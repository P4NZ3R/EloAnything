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
- `npm test` – unit tests (vitest): ELO rules in TS, plus `Server/tests/*.test.ts`, which run every migration on an
  in-process Postgres (PGlite, Supabase auth/roles stubbed in `Server/tests/db.ts`) and check votes, pools,
  SQL ELO = TS ELO, recompute, reset and RLS. Add a test there for every schema change.
- `npm run import:films -- --limit 300` – import the most widespread films from Wikidata with Wikipedia posters (`--dry-run` to preview without Supabase)
- `npm run import:games` – video games (Steam most played + most widespread on Wikipedia) and board games (most widespread on Wikipedia) with Wikipedia covers into `src/data/seed.json`; `--supabase` to insert (after the game categories migration is live)
- `npm run import:list` – match `data/titles.csv` (CSV `Title,Type,Year`; Type = Film/Series, Year optional) to Wikidata, fetch posters, write `src/data/seed.json` (demo data) and `data/match-report.md` (rows to check); add `--supabase` to also insert into the DB
- `npm run db:seed` – insert the items of `src/data/seed.json` into Supabase (new items only, scores untouched)
- `npm run posters:backfill` – find Wikipedia posters for items that have none
- `npm run posters:series` – switch series to TVmaze posters (seed.json + live DB with the service-role key; `--dry-run` to preview)

Without `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` the app runs in **mock mode**
(`src/lib/mockApi.ts`, items from `src/data/seed.json`, votes in localStorage) so the UI can be developed offline.

Categories live in `public.categories`; the site reads them at start-up (`api.listCategories()` in `main.tsx`; the
bundled list in `src/lib/categories.ts` is only for mock mode / a failed request), so **adding, renaming or hiding a
category is SQL only, no deploy**: `insert into categories (slug, name, question, parent_id, sort_order, seen_word,
hidden)`. `hidden = true` keeps it invisible to everyone (RLS) until it is ready; `seen_word` = 'seen' / 'played'
("Not played" for games). Which categories a visitor shows is their choice (first-visit picker + Account page,
stored in localStorage). Current tree: **Movies & TV** (`movies-tv`: `films`, `series`) and
**Games** (`games`: `videogames`, `boardgames`). Categories can be nested (`parent` in TS, `parent_id` in SQL): every
category with items has its **own pools** (see below) with their own scores and ranking. A **container**
(`container` in TS, `is_container` in SQL) only groups subcategories: no items (trigger), no voting; the UI opens its
first subcategory. The UI shows top-level tabs and, when the selected one has children, a row of subcategory tabs.
To add films / series, append rows to `data/titles.csv` and rerun `npm run import:list` (existing demo votes are kept;
new items start at 1000). Games: `npm run import:games` (see Commands).

## Votes, pools and scores

- `votes` is the **source of truth** (who voted, pair, winner, order). Never delete votes, except through the hard
  reset below.
- A **pool** is one leaderboard of a category: `global` (all votes), `user` (one person's votes) or `group` (its
  members' votes, including votes cast before joining). One vote updates every pool `pools_for_vote()` returns; the
  replay uses `pool_counts_vote()`: keep them in agreement.
- `pool_scores` is a **cache** of each pool's ELO, updated by `vote()`. A missing row = 1000 / 0 matches.
- `recompute_scores([slug])` rebuilds every pool from the vote log with the current formula. A migration that
  changes the ELO formula must end with `select public.recompute_scores();` (that is how changes become retroactive).
- `reset_scores(slug)`: the user's **manual hard reset**, run by hand in the Supabase SQL editor only. It **deletes
  the category's votes**, matchups, pool scores, rank snapshots and score history and adds a `score_resets` row.
  Voted items become `user_seen`; each voter's deleted votes go to `vote_offsets` so the "every 10 votes" coins go
  on from the same count (`votes_ever()`). Coins, streaks and daily completions are kept; pairs can be voted again.
  Never schedule it. recompute/reset/elo_apply are not callable by clients.
- `Server/manual/fresh_start.sql`: **wipes all play data** of every category (votes, scores, coins, streaks, seen
  answers, grids...), keeps accounts, groups, items and settings. Run by hand in the SQL editor only; tested in
  `reset.test.ts`.
- Matchmaking and `item_rankings` use the global pool. `my_item_rankings` (same columns) is the signed-in user's
  own pool (Ranking page: Everyone / Mine, `?board=mine`); it hides "not seen" items that have no personal matches.

## ELO rules (do not break these)

- A new item always starts at **1000** (implicitly: no `pool_scores` row yet).
- **Zero-sum invariant:** `sum(score - 1000) == 0` per pool, always (`elo_invariant_violations` must stay empty).
  - Every match uses ONE constant K for both items: setting `elo_k` (24).
  - `E_winner = 1 / (1 + 10^((loser - winner) / elo_scale))`, `elo_scale` = 200 (lower = the score gap matters more).
  - `delta = max(1, round(K * (1 - E_winner)))`, winner `+delta`, loser `-delta` (integers, no drift).
  - After changing `elo_k` or `elo_scale` in settings, run `select public.recompute_scores();` by hand.
  - Deleting an item would break the invariant: never hard-delete scored items; deactivate instead (`active = false`).
- ELO is computed **server-side only**, in `public.elo_apply()` (called by `vote()` and the replay). Clients cannot
  write scores (RLS). The TS copy in `src/lib/elo.ts` exists for mock mode and tests and must stay
  in sync with the SQL.
- A vote must reference a **matchup** issued by `public.get_matchup()` to the same user; each matchup
  can be voted once and expires after 1 hour. This stops clients voting arbitrary pairs or replaying votes.

## Matchmaking (`get_matchup()` in SQL, `src/lib/matchmaking.ts` in TS: keep in sync)

- Only items the user has seen (ticked in the grid or voted) are picked (`vote_seen_only`, see the grid section).
- Item A: unranked items first (fewer than `rank_min_matches_global`), then fewest `matches`, with a small random jitter.
- Item B (**recent form**): target = A's score + `form_shift(A)` = (A's win rate over its last `form_window` (20) global
  matches − 50%) × 2 × `form_max_shift` (150), 0 below `form_min_matches` (5). 80% wins → +90: hot items meet
  higher ones, cold items lower ones. B is within `match_range` (100) of the target when possible (same ordering), else
  one of the `match_fallback` (3) closest to it. Jitter: `match_jitter`. All in settings.
- A user is **never offered a pair they already voted** (`vote()` also refuses it; a hard reset deletes the votes).
  If A has no new opponent, the next A is tried.
- Items in the user's `user_unseen` list are never picked.

## Days

The day changes at **midnight Italian time** (`Europe/Rome`, summer time included) for everything daily: duels,
grids, coins, streaks, rank arrows, score history. SQL: `utc_today()` (old name, Italian date); TS: `siteToday()` in
`src/lib/daily.ts`.

## Daily "which have you seen?" grid (`get_setup` / `finish_setup`, `SetupGate` + `SetupGrid`)

- **Votes use only items the user has seen**: ticked in a grid (`user_seen`) or voted (any time), never "not seen"
  (`user_unseen`). Setting `vote_seen_only` = 0 brings back the old rule (every item not marked "not seen", seen first);
  the tests turn it off by default (`Server/tests/db.ts`), `setup.test.ts` turns it on.
- On the first visit of each day to a category's Vote or Daily page, if there are unanswered items (not seen, not
  "not seen", not voted), the grid shows up to `setup_items` (50) of them: today's daily duel items first, then the
  most global matches. Ticked = seen, the rest = not seen. An item is never offered twice; items added later show up
  the next day. `category_setups.done_at` = last grid (or "Later") of that category.
- Coins: `coins_setup` (50) for the first grid finished each day, any category (`coin_log` ref = the day).
  "Later" answers nothing, pays nothing; the grid comes back the next day.
- Out of pairs ("No new pairs left" from `get_matchup`): the Vote page offers "Show me more" (`get_setup(slug, true)`,
  any time, same coin rule).
- "Review what you've seen" (Account page, `/vote/<slug>?review`): `review_setup()` reopens the grid with **every item, sorted by name, with a search box** and the current
  answers pre-ticked (seen, or voted and not "not seen"); `finish_setup(..., p_review => true)` applies changes both ways,
  no coins, `done_at` unchanged.
- Guests with 20+ votes see a "add your email" nudge on the Vote page (`coin_state().guest` / `votes`).

## Tiers (`elo_tier()` / `item_rankings` view in SQL, `src/lib/tiers.ts` in TS: keep in sync)

Share of rated items strictly above: S < 2%, A < 10%, B < 25%, C < 40%, D < 60%, E < 80%, F rest.
Ties share rank (and tier). An item is rated (has rank/tier) once it has `rank_min_matches_global` (10) matches in the
global pool, `rank_min_matches_user` (3) in a personal pool, `rank_min_matches_group` (3) × the group's current
members in a group pool; fewer = "Not ranked yet".

## Daily duels and streaks (`get_daily` / `vote_daily` in SQL, `src/lib/daily.ts` in TS: keep in sync)

- Every day each category has `daily_duels_per_category` (10) shared duels, the same for everyone. The first visitor
  of the day creates them in `ensure_daily_duels()` (no scheduled job): items in `md5(day, category, item)` order,
  then sorted by global score and paired with their neighbour.
- A duel is done once the user voted that pair (any time since the last reset); duels with a "not seen" item are
  skipped. Finishing one category's set adds a `daily_completions` row; the streak (`user_streak()`) counts
  consecutive days and stays alive until today is over.
- Every vote returns `stats`: the duel's community split (since the last reset) and both items' global totals.
  The daily list only shows the split of duels the user already voted (no spoilers).

## Coins (`coin_log` in SQL, `src/lib/coins.ts` in TS: keep in sync)

- Earned server-side only, by triggers: +`coins_daily` (100) for the first `daily_completions` row of a day (any
  category, once a day), +`coins_per_votes` (5) every `coins_votes_step` (10) votes (all categories, no cap).
- `coin_log` is the source of truth (balance = sum); earning rows are unique per (user, reason, ref) so they are
  written once. `recompute_coins(user)` rebuilds earned coins from daily completions + votes (the guest merge does it
  through a trigger on `votes` updates). Future spending rows use other reasons and are never recomputed.
- `vote()` / `vote_daily()` return `coins` (balance after the vote); `my_coins()` for the header and Account page.
  Ways to spend coins: see `TODO.md`.

## Rank movement

- The first vote of each day in a category (trigger on `votes`) saves its global ranks in `rank_snapshots`
  (= ranks at midnight). `item_rankings.prev_rank` / `prev_day` come from the latest snapshot before today; the UI
  shows ▲n / ▼n / NEW. Snapshots older than 8 days are pruned on the way. Personal boards have no arrows.

## Item page (`/item/:id`)

- Ranking rows link to it. One RPC, `item_page(id)` (security definer; group rows filtered to the caller's groups):
  global rank / tier / record, personal and group ranks, and `item_score_history` (global score at the start of each
  day, written by the same first-vote snapshot as the rank arrows; never pruned; not rewritten by a recompute).

## Settings

`public.settings` (key / integer value) holds tunable rules; change them in the Supabase SQL editor, no deploy needed.
Clients can read it, not write it. `RANK_MIN_MATCHES` in `src/lib/tiers.ts` mirrors the defaults for mock mode.

## Accounts and skipping

- Every visitor gets a Supabase **anonymous (guest) session** automatically; they can attach an email
  (`updateUser`) to keep it, or log in elsewhere with a magic link. RPCs require a session.
- Logging in to an **existing** account from a guest session merges the guest's progress: `logInWithEmail` keeps a
  token from `create_merge_token()` in localStorage, and after the magic link signs in, `merge_guest(token)` moves
  the guest's votes / unseen / daily completions to the account and rebuilds its pools (`recompute_user_pools`).
  Works when the link is opened in the same browser. Global scores do not change.
- `profiles.display_name` (2-24 chars, `set_display_name()`) is what groups show; readable by its owner and fellow
  group members.

## Groups

- `groups` + `group_members`; `create_group` / `join_group(code)` / `leave_group` / `my_groups` RPCs. Creating or
  joining needs an email account and a display name. Invite link: `/join/<code>` (8 chars).
- Joining or leaving rebuilds the group's pools (`recompute_group`, advisory lock `group:<id>`; votes take it
  shared in `pools_for_vote`). Limits in settings: `group_max_members`, `groups_per_user`, `rank_min_matches_group` (per member).
- `group_item_rankings` (filter by `group_id` + `category_slug`), Ranking page tab per group (`?board=group:<id>`).
- `vote_stats()` adds `group_picks`: fellow members' latest pick on the pair (uses `auth.uid()`).
- **Friend profiles** (`/friend/:id`, linked from member names in a group): `friend_profile(friend, category)` (security
  definer, fellow group members only, no privacy switch by design) returns their personal board (`user_board()`), items
  you both voted on (biggest score gap first), suggestions (their rated items above 1000 you have not voted / marked not
  seen, top 20) and taste match (duels you both voted since the reset, latest pick each: same winner / total).
- "Not seen" on an item stores it in `user_unseen` (RLS: own rows only). There is no "skip this pair" option: the user must pick one or mark an item as not seen.

## Item requests (`/suggest`)

- The browser searches English Wikipedia (`src/lib/wikiSearch.ts`, no Supabase load) and sends the chosen Wikidata id
  to `request_item(qid)`. The server fetches Wikidata + Wikipedia itself through `wiki_fetch()` (Postgres `http`
  extension) and adds the item only if it has an English article described as a film / TV series
  (`wiki_kind()` = `kindFromDescription()` in TS and scripts: keep in sync) and is not in the list yet.
- Email accounts only, `item_requests_per_day` (5). Every request is logged in `item_requests`.
  Tests replace `wiki_fetch()` with canned answers.

## Images

Posters come from **Wikipedia's REST API** (lead image of the film article), film data from **Wikidata** (`external_id` = Wikidata id, e.g. `Q25188`). Both are public APIs: send a descriptive User-Agent (`WIKI_USER_AGENT`) and keep requests throttled.
**Series** posters come from **TVmaze** (Wikipedia mostly has logos / title cards for series): Wikidata P8600 = TVmaze id
(scripts also try the IMDb id), else the Wikipedia image. Same rule in `scripts/lib/tvmaze.mjs` and `request_item()`.
TVmaze data is CC BY-SA (credited in the footer), images may be hotlinked, API limit 20 calls / 10 s.
The DB stores only image URLs; nothing is stored or served by us. TVmaze originals are big (~600 kB), so `posterSrc()`
(`src/lib/posterUrl.ts`) loads TVmaze's 210px copy for thumbnails and a 500px WebP from the free `wsrv.nl` proxy for
cards (falls back to the original if the proxy fails). Never scrape sites whose terms forbid it (IMDb, Letterboxd, ...). Shared helpers: `scripts/lib/wiki.mjs`.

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
- Remote: GitHub `P4NZ3R/EloAnything`. Work on `dev`; `main` is production.

## Deploys (cost money: ask only when strictly necessary)

- A push to `main` triggers a **Netlify build** (uses the user's build credits) and the **Supabase GitHub
  integration** (applies new migrations in `Server/supabase/migrations`).
- Batch work on `dev` and test locally first (`npm run dev` talks to the real Supabase when `.env` is set).
- Only ask the user to push/merge to `main` when a change must be live (a user-visible fix or feature, or a
  migration the live site needs). Never for docs-only, scripts-only or refactor-only changes; say so instead and
  let those wait for the next real deploy.
