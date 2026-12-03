-- Fantasy Football Assistant: database setup for Supabase.
-- Paste this into Supabase → SQL Editor → New query, and click Run. Safe to run more than once.
--
-- Accounts live in Supabase Auth (auth.users). This file creates the one table the app needs:
-- saved teams. Row Level Security makes every row visible only to the account that owns it,
-- so even with the public (publishable/anon) key nobody can read another person's teams.

create table if not exists public.teams (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null,
  platform    text not null default 'manual',     -- manual | sleeper | espn
  data        jsonb not null default '{}'::jsonb,  -- roster, lineup slots, scoring, linked league
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists teams_owner_id_idx on public.teams (owner_id);

alter table public.teams enable row level security;

drop policy if exists "Users can read their own teams" on public.teams;
create policy "Users can read their own teams" on public.teams
  for select to authenticated using ((select auth.uid()) = owner_id);

drop policy if exists "Users can add their own teams" on public.teams;
create policy "Users can add their own teams" on public.teams
  for insert to authenticated with check ((select auth.uid()) = owner_id);

drop policy if exists "Users can update their own teams" on public.teams;
create policy "Users can update their own teams" on public.teams
  for update to authenticated using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);

drop policy if exists "Users can delete their own teams" on public.teams;
create policy "Users can delete their own teams" on public.teams
  for delete to authenticated using ((select auth.uid()) = owner_id);

-- Logged-out visitors get no access at all.
revoke all on public.teams from anon;
grant select, insert, update, delete on public.teams to authenticated;
