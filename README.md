# EloAnythingServer

Supabase backend for EloAnything (frontend: the EloAnything repo).

- `supabase/migrations/` – database schema, applied in filename order (`<timestamp>_<name>.sql`).
  Never edit an applied migration: add a new file with a later timestamp.
- `supabase/config.toml` – Supabase CLI config (auth: anonymous sign-ins + email).

Apply: Supabase GitHub integration (deploys migrations on push to the production branch),
or `npx supabase link --project-ref <ref>` then `npx supabase db push`.
