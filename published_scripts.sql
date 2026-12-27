-- AUREX Hub: shared public scripts + admin-only publishing
-- Run this entire file once in Supabase Dashboard > SQL Editor.

create table if not exists public.aurex_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.published_scripts (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 100),
  category text not null default 'All Scripts' check (char_length(category) <= 80),
  version text not null default 'v1.0' check (char_length(version) <= 40),
  banner text,
  description_th text not null default '',
  description_en text not null default '',
  code text not null check (char_length(code) between 1 and 120000),
  author text not null default 'AUREX Creator' check (char_length(author) <= 80),
  author_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.aurex_admins enable row level security;
alter table public.published_scripts enable row level security;

drop policy if exists "Admins can read their own role" on public.aurex_admins;
create policy "Admins can read their own role"
  on public.aurex_admins for select to authenticated
  using (user_id = (select auth.uid()));

-- Everyone can browse published scripts. Source code is public by design.
drop policy if exists "Public can read published scripts" on public.published_scripts;
create policy "Public can read published scripts"
  on public.published_scripts for select to anon, authenticated
  using (true);

-- Only a user explicitly added to aurex_admins can publish.
drop policy if exists "Admins can publish scripts" on public.published_scripts;
create policy "Admins can publish scripts"
  on public.published_scripts for insert to authenticated
  with check (
    author_id = (select auth.uid())
    and exists (
      select 1 from public.aurex_admins a
      where a.user_id = (select auth.uid())
    )
  );

drop policy if exists "Admins can update their own published scripts" on public.published_scripts;
create policy "Admins can update their own published scripts"
  on public.published_scripts for update to authenticated
  using (
    author_id = (select auth.uid())
    and exists (select 1 from public.aurex_admins a where a.user_id = (select auth.uid()))
  )
  with check (
    author_id = (select auth.uid())
    and exists (select 1 from public.aurex_admins a where a.user_id = (select auth.uid()))
  );

drop policy if exists "Admins can delete their own published scripts" on public.published_scripts;
create policy "Admins can delete their own published scripts"
  on public.published_scripts for delete to authenticated
  using (
    author_id = (select auth.uid())
    and exists (select 1 from public.aurex_admins a where a.user_id = (select auth.uid()))
  );

grant select on public.published_scripts to anon, authenticated;
grant insert, update, delete on public.published_scripts to authenticated;
grant select on public.aurex_admins to authenticated;

-- After creating your account with the AUREX Hub login page, set its email below
-- and run this INSERT separately in the SQL Editor to grant admin publishing rights.
-- Replace you@example.com with the exact email used to register.
--
-- insert into public.aurex_admins (user_id)
-- select id from auth.users where lower(email) = lower('you@example.com')
-- on conflict (user_id) do nothing;
