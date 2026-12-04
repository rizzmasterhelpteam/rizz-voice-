alter table public.voice_profiles
  add column if not exists captions boolean not null default true,
  add column if not exists reduced_motion boolean not null default false,
  add column if not exists onboarding_completed boolean not null default false,
  add column if not exists onboarding_profile jsonb;

alter table public.voice_sessions
  add column if not exists summary text not null default '',
  add column if not exists recap jsonb,
  add column if not exists app_scenario text,
  add column if not exists client_ref text;

create unique index if not exists voice_sessions_user_client_ref
  on public.voice_sessions (user_id, client_ref);

alter table public.voice_reports
  add column if not exists app_category text;

create or replace function public.voice_reserve_tester_request(p_user uuid)
returns integer
language sql
security invoker
set search_path = ''
as $$
  insert into public.voice_usage as u (user_id, day, turns)
  values (p_user, (now() at time zone 'utc')::date, 1)
  on conflict (user_id, day) do update set turns = u.turns + 1
    where u.turns < 30
  returning turns;
$$;

revoke all on function public.voice_reserve_tester_request(uuid) from public, anon, authenticated;
grant execute on function public.voice_reserve_tester_request(uuid) to service_role;
