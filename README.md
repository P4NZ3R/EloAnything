# EloAnything

Vote between two items, rank everything with ELO. First category: films.

## Run locally

```powershell
npm install
npm run dev
```

Without Supabase env vars the app runs in demo mode (votes stored in the browser).

## Setup

1. **Supabase**
   - Schema: `Server/supabase/migrations/`, applied by the Supabase GitHub integration (working directory `Server`, production branch `main`), or `npx supabase db push` from `Server/`.
   - *Authentication → Sign In / Providers*: enable **Allow anonymous sign-ins** and **Email**.
   - *Authentication → URL Configuration*: set Site URL to your Netlify URL and add
     `http://localhost:5173/**` and `https://<your-site>.netlify.app/**` to Redirect URLs.
2. **Env** – copy `.env.example` to `.env` and fill in:
   - `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (Project Settings → API)
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (import script only)
   - `WIKI_USER_AGENT` (optional): e.g. `EloAnything/0.1 (https://your-site.netlify.app; your contact)`
3. **Import items** – `npm run import:list -- --supabase` inserts the films and series listed in `data/titles.csv`
   (check `data/match-report.md` for titles that did not match). Re-running skips existing ones.
   Optional bulk import: `npm run import:films -- --limit 300`. Missing posters: `npm run posters:backfill`.
4. **Netlify** – connect the repo; build settings come from `netlify.toml`. Add `VITE_SUPABASE_URL`
   and `VITE_SUPABASE_ANON_KEY` as environment variables in the Netlify site settings.

## ELO

Zero-sum: total points per category always equal `items × 1000`. See `CLAUDE.md` for the exact rules.
Check it any time in the SQL editor: `select * from elo_invariant_violations;` (should return no rows).
