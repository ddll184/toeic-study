-- ============================================================================
-- 2027 TOEIC Study Hub — Supabase Multi-User Schema & RLS Policies
-- ============================================================================
-- Run this entire script ONCE in Supabase Dashboard -> SQL Editor -> New query.
-- Safe to re-run (idempotent).
--
-- Security model:
--   1. `user_study_state`: strictly private per user (only auth.uid() = user_id).
--   2. `study_buddy_summary`: readable ONLY by authenticated (invited) users
--      so you and your friend can see each other's study progress; writable
--      ONLY by the row owner (auth.uid() = user_id). Anonymous visitors cannot
--      read or write either table.
-- ============================================================================

-- 1. Private per-user full study state
create table if not exists public.user_study_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  state_json jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.user_study_state enable row level security;

drop policy if exists "Users read own study state" on public.user_study_state;
create policy "Users read own study state"
  on public.user_study_state
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users insert own study state" on public.user_study_state;
create policy "Users insert own study state"
  on public.user_study_state
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users update own study state" on public.user_study_state;
create policy "Users update own study state"
  on public.user_study_state
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users delete own study state" on public.user_study_state;
create policy "Users delete own study state"
  on public.user_study_state
  for delete
  to authenticated
  using (auth.uid() = user_id);

-- 2. Shared study-buddy summary leaderboard (authenticated invited users only)
create table if not exists public.study_buddy_summary (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Learner',
  target_score text not null default '730–800',
  current_week text not null default 'week-01',
  mastered_count integer not null default 0,
  total_words integer not null default 0,
  tasks_done integer not null default 0,
  tasks_total integer not null default 0,
  quiz_correct integer not null default 0,
  quiz_answered integer not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.study_buddy_summary enable row level security;

drop policy if exists "Authenticated buddies read summaries" on public.study_buddy_summary;
create policy "Authenticated buddies read summaries"
  on public.study_buddy_summary
  for select
  to authenticated
  using (true);

drop policy if exists "Users insert own buddy summary" on public.study_buddy_summary;
create policy "Users insert own buddy summary"
  on public.study_buddy_summary
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users update own buddy summary" on public.study_buddy_summary;
create policy "Users update own buddy summary"
  on public.study_buddy_summary
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users delete own buddy summary" on public.study_buddy_summary;
create policy "Users delete own buddy summary"
  on public.study_buddy_summary
  for delete
  to authenticated
  using (auth.uid() = user_id);

-- 3. Enable Supabase Realtime broadcasts (idempotent; Postgres RLS still enforced!)
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'user_study_state'
  ) then
    alter publication supabase_realtime add table public.user_study_state;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'study_buddy_summary'
  ) then
    alter publication supabase_realtime add table public.study_buddy_summary;
  end if;
end $$;
