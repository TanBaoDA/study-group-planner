-- sTUDi database. Paste this whole file into Supabase → SQL Editor → Run (once).
-- The tables are closed to the browser (row level security with no policies). The app
-- only talks to the functions below, which check the secret tokens in the links.


create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  manage_token uuid not null default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 100),
  duration int not null check (duration between 15 and 1440),
  time_zone text not null default 'Europe/Amsterdam',
  dates date[] not null check (cardinality(dates) between 1 and 120),
  -- { "2026-09-21": [32, 33, ...] } : open 15-minute slots per date
  open_times jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists public.responses (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events (id) on delete cascade,
  edit_token uuid not null default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 60),
  availability jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists responses_event_idx on public.responses (event_id);

alter table public.events enable row level security;
alter table public.responses enable row level security;
revoke all on public.events, public.responses from anon, authenticated;

-- Organiser creates an event; returns the event id and the private manage token.
create or replace function public.create_event(
  p_title text, p_duration int, p_dates date[], p_open jsonb
) returns json language plpgsql security definer set search_path = public as $$
declare e public.events;
begin
  insert into events (title, duration, dates, open_times)
  values (trim(p_title), p_duration, p_dates, p_open)
  returning * into e;
  return json_build_object('id', e.id, 'manage_token', e.manage_token);
end $$;

-- Anyone with the participant link reads the event (never the manage token).
create or replace function public.get_event(p_event uuid)
returns json language sql security definer set search_path = public stable as $$
  select json_build_object(
    'id', e.id, 'title', e.title, 'duration', e.duration, 'time_zone', e.time_zone,
    'dates', e.dates, 'open_times', e.open_times,
    'response_count', (select count(*) from responses r where r.event_id = e.id)
  ) from events e where e.id = p_event;
$$;

-- Organiser edits the event. After the first response, dates and open times are locked (D1);
-- title and duration can still change.
create or replace function public.update_event(
  p_event uuid, p_manage uuid, p_title text, p_duration int, p_dates date[], p_open jsonb
) returns json language plpgsql security definer set search_path = public as $$
declare e public.events; answered int;
begin
  select * into e from events where id = p_event and manage_token = p_manage;
  if not found then raise exception 'not_allowed'; end if;
  select count(*) into answered from responses where event_id = p_event;
  if answered > 0 and (e.dates <> p_dates or e.open_times <> p_open) then
    raise exception 'dates_locked';
  end if;
  update events set title = trim(p_title), duration = p_duration, dates = p_dates, open_times = p_open
  where id = p_event;
  return public.get_event(p_event);
end $$;

-- Participant submits, or changes their own answer with the edit token kept in their browser.
create or replace function public.submit_response(
  p_event uuid, p_name text, p_availability jsonb,
  p_response uuid default null, p_edit_token uuid default null
) returns json language plpgsql security definer set search_path = public as $$
declare r public.responses;
begin
  if not exists (select 1 from events where id = p_event) then raise exception 'no_event'; end if;
  if p_response is not null then
    update responses set name = trim(p_name), availability = p_availability, updated_at = now()
    where id = p_response and event_id = p_event and edit_token = p_edit_token
    returning * into r;
  end if;
  if r.id is null then
    insert into responses (event_id, name, availability)
    values (p_event, trim(p_name), p_availability)
    returning * into r;
  end if;
  return json_build_object('id', r.id, 'edit_token', r.edit_token);
end $$;

-- Participant reloads their own answer.
create or replace function public.get_my_response(p_response uuid, p_edit_token uuid)
returns json language sql security definer set search_path = public stable as $$
  select json_build_object('id', id, 'name', name, 'availability', availability)
  from responses where id = p_response and edit_token = p_edit_token;
$$;

-- Organiser reads all answers with the private manage link.
create or replace function public.get_results(p_event uuid, p_manage uuid)
returns json language plpgsql security definer set search_path = public stable as $$
begin
  if not exists (select 1 from events where id = p_event and manage_token = p_manage) then
    raise exception 'not_allowed';
  end if;
  return coalesce((
    select json_agg(json_build_object('id', id, 'name', name, 'availability', availability)
                    order by created_at)
    from responses where event_id = p_event), '[]'::json);
end $$;

-- Organiser deletes the event and all answers (privacy).
create or replace function public.delete_event(p_event uuid, p_manage uuid)
returns void language sql security definer set search_path = public as $$
  delete from events where id = p_event and manage_token = p_manage;
$$;

revoke all on function public.create_event, public.get_event, public.update_event,
  public.submit_response, public.get_my_response, public.get_results, public.delete_event from public;
grant execute on function public.create_event, public.get_event, public.update_event,
  public.submit_response, public.get_my_response, public.get_results, public.delete_event to anon, authenticated;
