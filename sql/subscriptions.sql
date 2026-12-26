-- Run once in Supabase: SQL Editor, New query, paste, Run.
create table if not exists public.subscriptions (
  id text primary key,
  customer_id text not null,
  email text not null,
  plan text,
  status text not null,
  access boolean not null default false,
  current_period_end timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists subscriptions_email on public.subscriptions (email);
alter table public.subscriptions enable row level security;
-- people can read their own rows; only the server can write
drop policy if exists "read own subscription" on public.subscriptions;
create policy "read own subscription" on public.subscriptions
  for select to authenticated using (email = lower(auth.jwt() ->> 'email'));
grant select on public.subscriptions to authenticated;
grant all on public.subscriptions to service_role;
