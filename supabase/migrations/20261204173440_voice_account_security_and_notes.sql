create table if not exists public.voice_user_notes (
  user_id uuid primary key references auth.users(id) on delete cascade,
  note text not null check (char_length(note) between 1 and 4000 and btrim(note) <> ''),
  updated_at timestamptz not null default now()
);

alter table public.voice_user_notes enable row level security;

-- The frontend uses Supabase Auth. Voice data is served by ownership-checked API routes.
drop policy if exists "Read own profile" on public.voice_profiles;
drop policy if exists "Read own sessions" on public.voice_sessions;
revoke all on table public.voice_profiles, public.voice_sessions, public.voice_purchases,
  public.voice_usage, public.voice_reports, public.voice_user_notes from public, anon, authenticated;
grant select, insert, update, delete on table public.voice_profiles, public.voice_sessions, public.voice_purchases,
  public.voice_usage, public.voice_reports, public.voice_user_notes to service_role;

-- Apply the report quota and write the report in one transaction.
create or replace function public.voice_submit_report(
  p_user uuid, p_reason text, p_category text, p_content text, p_note text
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare report_id uuid;
begin
  if not public.voice_reserve_report(p_user) then
    return null;
  end if;

  insert into public.voice_reports (user_id, reason, app_category, content, note)
  values (p_user, p_reason, p_category, p_content, p_note)
  returning id into report_id;
  return report_id;
end;
$$;

revoke all on function public.voice_submit_report(uuid, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.voice_submit_report(uuid, text, text, text, text)
  to service_role;

create or replace function public.voice_session_active(p_user uuid, p_session uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1 from auth.sessions
    where id = p_session
      and user_id = p_user
      and (not_after is null or not_after > now())
  );
$$;

revoke all on function public.voice_session_active(uuid, uuid) from public, anon, authenticated;
grant execute on function public.voice_session_active(uuid, uuid) to service_role;
