-- Scheduled AI Assistant Jobs (one-time & recurring) with in-app and agent-email delivery.
-- Restricted to owner, admin, and member roles (readonly & billing excluded).
-- Private per-membership within an organisation (matching assistant_threads).

set search_path = public, extensions, pg_catalog;

-- ---------------------------------------------------------------------------
-- 1. Extend user_notifications kinds & source types for scheduled assistant jobs
-- ---------------------------------------------------------------------------

alter table public.user_notifications
  drop constraint if exists user_notifications_kind_check;

alter table public.user_notifications
  add constraint user_notifications_kind_check
  check (
    kind in (
      'email.received',
      'timeline.mention',
      'assistant.job_completed',
      'assistant.job_failed'
    )
  );

alter table public.user_notifications
  drop constraint if exists user_notifications_source_type_check;

alter table public.user_notifications
  add constraint user_notifications_source_type_check
  check (
    source_type in (
      'email_message',
      'timeline_event',
      'assistant_job_run'
    )
  );

-- ---------------------------------------------------------------------------
-- 2. assistant_scheduled_jobs
-- ---------------------------------------------------------------------------

create table public.assistant_scheduled_jobs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organisations (id) on delete cascade,
  owner_membership_id uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references public.profiles (id) on delete set null,
  updated_by uuid references public.profiles (id) on delete set null,
  deleted_at timestamptz,
  version integer not null default 1 check (version > 0),

  name text not null check (char_length(trim(name)) between 1 and 160),
  prompt text not null check (char_length(trim(prompt)) between 1 and 8000),

  schedule_type text not null check (schedule_type in ('once', 'recurring')),
  status text not null default 'active'
    check (status in ('active', 'paused', 'completed', 'cancelled')),

  -- One-time schedule target
  run_at timestamptz,

  -- Recurring schedule fields
  frequency text check (
    frequency is null
    or frequency in ('hourly', 'daily', 'weekly', 'monthly', 'yearly')
  ),
  interval_count smallint not null default 1 check (interval_count between 1 and 365),
  weekdays smallint[],
  day_of_month smallint check (day_of_month is null or (day_of_month between 1 and 31)),
  month_of_year smallint check (month_of_year is null or (month_of_year between 1 and 12)),
  month_end_policy text not null default 'clamp'
    check (month_end_policy in ('clamp', 'last_day', 'skip')),
  local_run_time time not null default time '09:00:00',
  timezone text not null default 'UTC' check (char_length(trim(timezone)) between 1 and 100),
  start_on date,
  anchor_on date,
  end_on date,
  max_occurrences integer check (max_occurrences is null or max_occurrences >= 1),

  -- Delivery & thread settings
  delivery_channel text not null default 'auto'
    check (delivery_channel in ('auto', 'in_app', 'email', 'both')),
  thread_mode text not null default 'reuse_thread'
    check (thread_mode in ('reuse_thread', 'new_thread')),
  assistant_thread_id uuid references public.assistant_threads (id) on delete set null,

  -- Execution tracking & lease
  next_run_at timestamptz,
  last_run_at timestamptz,
  last_run_status text check (
    last_run_status is null
    or last_run_status in ('running', 'completed', 'failed', 'skipped')
  ),
  last_error_message text,
  run_count integer not null default 0 check (run_count >= 0),
  consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
  paused_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  lease_holder text,
  lease_expires_at timestamptz,

  constraint assistant_scheduled_jobs_org_id_id_key unique (org_id, id),
  constraint assistant_scheduled_jobs_owner_membership_fk
    foreign key (org_id, owner_membership_id)
    references public.memberships (org_id, id)
    on delete cascade,
  constraint assistant_scheduled_jobs_once_requires_run_at
    check (schedule_type <> 'once' or run_at is not null),
  constraint assistant_scheduled_jobs_recurring_requires_frequency
    check (schedule_type <> 'recurring' or frequency is not null),
  constraint assistant_scheduled_jobs_end_after_start
    check (end_on is null or start_on is null or end_on >= start_on)
);

comment on table public.assistant_scheduled_jobs is
  'Per-membership scheduled AI Assistant jobs (one-time and recurring) scoped to an organisation.';

create index assistant_scheduled_jobs_due_global_idx
  on public.assistant_scheduled_jobs (next_run_at, id)
  where deleted_at is null and status = 'active' and next_run_at is not null;

create index assistant_scheduled_jobs_owner_list_idx
  on public.assistant_scheduled_jobs (org_id, owner_membership_id, status, next_run_at, id)
  where deleted_at is null;

create trigger assistant_scheduled_jobs_stamp_business_row
before insert or update on public.assistant_scheduled_jobs
for each row execute function private.stamp_business_row();

alter table public.assistant_scheduled_jobs enable row level security;

create policy assistant_scheduled_jobs_select_owner
on public.assistant_scheduled_jobs
for select
to authenticated
using (
  deleted_at is null
  and owner_membership_id = private.current_membership_id(org_id)
  and private.has_org_role(org_id, array['owner', 'admin', 'member'])
);

revoke all on table public.assistant_scheduled_jobs from public, anon, authenticated;
grant select on table public.assistant_scheduled_jobs to authenticated;
grant select, insert, update, delete on table public.assistant_scheduled_jobs to service_role;

-- ---------------------------------------------------------------------------
-- 3. assistant_job_runs
-- ---------------------------------------------------------------------------

create table public.assistant_job_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organisations (id) on delete cascade,
  job_id uuid not null,
  owner_membership_id uuid not null,
  occurrence_key text not null check (char_length(occurrence_key) between 1 and 128),
  trigger text not null default 'scheduled' check (trigger in ('scheduled', 'manual')),
  scheduled_for timestamptz,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  status text not null default 'running'
    check (status in ('running', 'completed', 'failed', 'skipped')),
  summary_preview text,
  assistant_thread_id uuid references public.assistant_threads (id) on delete set null,
  assistant_message_id uuid,
  tool_calls_used text[] not null default '{}'::text[],
  blocked_tools text[] not null default '{}'::text[],
  in_app_notified boolean not null default false,
  email_sent boolean not null default false,
  email_run_id uuid references public.org_agent_email_runs (id) on delete set null,
  delivery_warning text,
  error_code text,
  error_message text,
  claimed_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint assistant_job_runs_job_fk
    foreign key (org_id, job_id)
    references public.assistant_scheduled_jobs (org_id, id)
    on delete cascade,
  constraint assistant_job_runs_owner_membership_fk
    foreign key (org_id, owner_membership_id)
    references public.memberships (org_id, id)
    on delete cascade,
  constraint assistant_job_runs_job_occurrence_uidx
    unique (job_id, occurrence_key)
);

comment on table public.assistant_job_runs is
  'Execution audit log and idempotency ledger for scheduled AI Assistant jobs.';

create index assistant_job_runs_job_recent_idx
  on public.assistant_job_runs (job_id, created_at desc, id desc);

create index assistant_job_runs_org_created_idx
  on public.assistant_job_runs (org_id, created_at desc);

create index assistant_job_runs_running_idx
  on public.assistant_job_runs (status, started_at)
  where status = 'running';

alter table public.assistant_job_runs enable row level security;

create policy assistant_job_runs_select_owner
on public.assistant_job_runs
for select
to authenticated
using (
  owner_membership_id = private.current_membership_id(org_id)
  and private.has_org_role(org_id, array['owner', 'admin', 'member'])
);

revoke all on table public.assistant_job_runs from public, anon, authenticated;
grant select on table public.assistant_job_runs to authenticated;
grant select, insert, update, delete on table public.assistant_job_runs to service_role;

-- ---------------------------------------------------------------------------
-- 4. Next-run calculation helper (one-time + hourly/daily/weekly/monthly/yearly)
-- ---------------------------------------------------------------------------

create or replace function private.compute_assistant_job_next_run_at(
  p_schedule_type text,
  p_run_at timestamptz,
  p_frequency text,
  p_interval_count smallint,
  p_anchor_on date,
  p_start_on date,
  p_end_on date,
  p_timezone text,
  p_local_run_time time,
  p_day_of_month smallint,
  p_weekdays smallint[],
  p_month_of_year smallint,
  p_month_end_policy text,
  p_from timestamptz default now()
)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
declare
  tz text := coalesce(nullif(trim(p_timezone), ''), 'UTC');
  local_probe timestamp;
  start_date date;
  anchor_date date;
  eff_weekdays smallint[];
  eff_dom smallint;
  eff_moy smallint;
  base_ts timestamptz;
  hours_step integer;
  elapsed_hours bigint;
  steps bigint;
  next_ts timestamptz;
begin
  -- Validate IANA timezone cleanly.
  begin
    local_probe := (p_from at time zone tz);
  exception
    when others then
      raise exception 'Invalid timezone %', tz
        using errcode = '22023';
  end;

  if p_schedule_type = 'once' then
    if p_run_at is null then
      raise exception 'run_at is required for one-time jobs'
        using errcode = '22023';
    end if;
    return p_run_at;
  end if;

  if p_frequency is null
    or p_frequency not in ('hourly', 'daily', 'weekly', 'monthly', 'yearly')
  then
    raise exception 'frequency must be hourly, daily, weekly, monthly, or yearly'
      using errcode = '22023';
  end if;

  start_date := coalesce(p_start_on, local_probe::date);
  anchor_date := coalesce(p_anchor_on, start_date);

  if p_frequency = 'hourly' then
    hours_step := greatest(coalesce(p_interval_count, 1)::integer, 1);
    base_ts := coalesce(
      p_run_at,
      ((start_date + coalesce(p_local_run_time, time '09:00:00')) at time zone tz)
    );
    if base_ts > p_from then
      next_ts := base_ts;
    else
      elapsed_hours := floor(extract(epoch from (p_from - base_ts)) / 3600.0)::bigint;
      steps := (elapsed_hours / hours_step) + 1;
      next_ts := base_ts + make_interval(hours => (steps * hours_step)::integer);
    end if;
    if p_end_on is not null and (next_ts at time zone tz)::date > p_end_on then
      return null;
    end if;
    return next_ts;
  end if;

  eff_weekdays := p_weekdays;
  if p_frequency = 'weekly' then
    if eff_weekdays is null or array_length(eff_weekdays, 1) is null then
      eff_weekdays := array[extract(isodow from start_date)::smallint];
    end if;
    if exists (select 1 from unnest(eff_weekdays) as d where d < 1 or d > 7) then
      raise exception 'weekdays must contain ISO day numbers 1 (Mon) through 7 (Sun)'
        using errcode = '22023';
    end if;
  end if;

  eff_dom := p_day_of_month;
  if p_frequency in ('monthly', 'yearly') and eff_dom is null then
    eff_dom := extract(day from start_date)::smallint;
  end if;

  eff_moy := p_month_of_year;
  if p_frequency = 'yearly' and eff_moy is null then
    eff_moy := extract(month from start_date)::smallint;
  end if;

  return private.compute_recurring_next_run_at(
    p_frequency,
    coalesce(p_interval_count, 1::smallint),
    anchor_date,
    start_date,
    p_end_on,
    tz,
    coalesce(p_local_run_time, time '09:00:00'),
    eff_dom,
    eff_weekdays,
    eff_moy,
    coalesce(p_month_end_policy, 'clamp'),
    p_from
  );
end;
$$;

revoke all on function private.compute_assistant_job_next_run_at(
  text, timestamptz, text, smallint, date, date, date, text, time, smallint, smallint[], smallint, text, timestamptz
) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Authenticated CRUD RPCs (owner, admin, member only)
-- ---------------------------------------------------------------------------

create or replace function public.create_assistant_scheduled_job(
  p_org_id uuid,
  p_name text,
  p_prompt text,
  p_schedule_type text,
  p_run_at timestamptz default null,
  p_frequency text default null,
  p_interval_count smallint default 1,
  p_weekdays smallint[] default null,
  p_day_of_month smallint default null,
  p_month_of_year smallint default null,
  p_month_end_policy text default 'clamp',
  p_local_run_time time default time '09:00:00',
  p_timezone text default null,
  p_start_on date default null,
  p_end_on date default null,
  p_max_occurrences integer default null,
  p_delivery_channel text default 'auto',
  p_thread_mode text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  membership_row public.memberships;
  org_tz text;
  resolved_tz text;
  clean_name text;
  clean_prompt text;
  resolved_thread_mode text;
  resolved_start date;
  resolved_weekdays smallint[];
  resolved_dom smallint;
  resolved_moy smallint;
  computed_next timestamptz;
  user_active_count integer;
  org_active_count integer;
  created_row public.assistant_scheduled_jobs;
begin
  if actor_id is null then
    raise exception 'Authentication is required' using errcode = '42501';
  end if;

  if not private.has_org_role(p_org_id, array['owner', 'admin', 'member']) then
    raise exception 'Only owners, admins, and members can schedule AI assistant jobs'
      using errcode = '42501';
  end if;

  select * into membership_row
  from public.memberships m
  where m.org_id = p_org_id
    and m.user_id = actor_id
    and m.status = 'active'
  limit 1;

  if membership_row.id is null then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  select o.timezone into org_tz
  from public.organisations o
  where o.id = p_org_id and o.deleted_at is null;

  resolved_tz := coalesce(nullif(trim(coalesce(p_timezone, '')), ''), nullif(trim(coalesce(org_tz, '')), ''), 'UTC');
  clean_name := nullif(trim(coalesce(p_name, '')), '');
  clean_prompt := nullif(trim(coalesce(p_prompt, '')), '');

  if clean_name is null or char_length(clean_name) > 160 then
    raise exception 'Job name must be between 1 and 160 characters' using errcode = '22023';
  end if;

  if clean_prompt is null or char_length(clean_prompt) > 8000 then
    raise exception 'Job prompt must be between 1 and 8000 characters' using errcode = '22023';
  end if;

  if p_schedule_type not in ('once', 'recurring') then
    raise exception 'schedule_type must be once or recurring' using errcode = '22023';
  end if;

  if p_delivery_channel not in ('auto', 'in_app', 'email', 'both') then
    raise exception 'delivery_channel must be auto, in_app, email, or both' using errcode = '22023';
  end if;

  resolved_thread_mode := coalesce(
    nullif(trim(coalesce(p_thread_mode, '')), ''),
    case when p_schedule_type = 'recurring' then 'reuse_thread' else 'new_thread' end
  );
  if resolved_thread_mode not in ('reuse_thread', 'new_thread') then
    raise exception 'thread_mode must be reuse_thread or new_thread' using errcode = '22023';
  end if;

  if p_schedule_type = 'once' then
    if p_run_at is null then
      raise exception 'run_at is required for one-time jobs' using errcode = '22023';
    end if;
    if p_run_at <= now() - interval '1 minute' then
      raise exception 'run_at must be in the future' using errcode = '22023';
    end if;
    computed_next := private.compute_assistant_job_next_run_at(
      'once', p_run_at, null, 1::smallint, null, null, null, resolved_tz,
      coalesce(p_local_run_time, time '09:00:00'), null, null, null, 'clamp', now()
    );
  else
    resolved_start := coalesce(p_start_on, (now() at time zone resolved_tz)::date);
    resolved_weekdays := p_weekdays;
    if p_frequency = 'weekly' and (resolved_weekdays is null or array_length(resolved_weekdays, 1) is null) then
      resolved_weekdays := array[extract(isodow from resolved_start)::smallint];
    end if;
    resolved_dom := p_day_of_month;
    if p_frequency in ('monthly', 'yearly') and resolved_dom is null then
      resolved_dom := extract(day from resolved_start)::smallint;
    end if;
    resolved_moy := p_month_of_year;
    if p_frequency = 'yearly' and resolved_moy is null then
      resolved_moy := extract(month from resolved_start)::smallint;
    end if;

    computed_next := private.compute_assistant_job_next_run_at(
      'recurring',
      p_run_at,
      p_frequency,
      coalesce(p_interval_count, 1::smallint),
      resolved_start,
      resolved_start,
      p_end_on,
      resolved_tz,
      coalesce(p_local_run_time, time '09:00:00'),
      resolved_dom,
      resolved_weekdays,
      resolved_moy,
      coalesce(p_month_end_policy, 'clamp'),
      now()
    );
    if computed_next is null then
      raise exception 'Schedule does not produce any future run time' using errcode = '22023';
    end if;
  end if;

  select count(*)::integer into user_active_count
  from public.assistant_scheduled_jobs j
  where j.org_id = p_org_id
    and j.owner_membership_id = membership_row.id
    and j.deleted_at is null
    and j.status = 'active';

  if user_active_count >= 25 then
    raise exception 'Maximum of 25 active scheduled jobs per member reached' using errcode = '22023';
  end if;

  select count(*)::integer into org_active_count
  from public.assistant_scheduled_jobs j
  where j.org_id = p_org_id
    and j.deleted_at is null
    and j.status = 'active';

  if org_active_count >= 100 then
    raise exception 'Maximum of 100 active scheduled jobs per organisation reached' using errcode = '22023';
  end if;

  insert into public.assistant_scheduled_jobs (
    org_id, owner_membership_id, created_by, updated_by,
    name, prompt, schedule_type, status,
    run_at, frequency, interval_count, weekdays, day_of_month, month_of_year,
    month_end_policy, local_run_time, timezone, start_on, anchor_on, end_on, max_occurrences,
    delivery_channel, thread_mode, next_run_at
  )
  values (
    p_org_id, membership_row.id, actor_id, actor_id,
    clean_name, clean_prompt, p_schedule_type, 'active',
    case when p_schedule_type = 'once' then p_run_at else p_run_at end,
    case when p_schedule_type = 'recurring' then p_frequency else null end,
    coalesce(p_interval_count, 1::smallint),
    case when p_schedule_type = 'recurring' then resolved_weekdays else null end,
    case when p_schedule_type = 'recurring' then resolved_dom else null end,
    case when p_schedule_type = 'recurring' then resolved_moy else null end,
    coalesce(p_month_end_policy, 'clamp'),
    coalesce(p_local_run_time, time '09:00:00'),
    resolved_tz,
    case when p_schedule_type = 'recurring' then resolved_start else null end,
    case when p_schedule_type = 'recurring' then resolved_start else null end,
    case when p_schedule_type = 'recurring' then p_end_on else null end,
    case when p_schedule_type = 'recurring' then p_max_occurrences else 1 end,
    p_delivery_channel,
    resolved_thread_mode,
    computed_next
  )
  returning * into created_row;

  return to_jsonb(created_row);
end;
$$;

revoke all on function public.create_assistant_scheduled_job(
  uuid, text, text, text, timestamptz, text, smallint, smallint[], smallint, smallint,
  text, time, text, date, date, integer, text, text
) from public, anon;
grant execute on function public.create_assistant_scheduled_job(
  uuid, text, text, text, timestamptz, text, smallint, smallint[], smallint, smallint,
  text, time, text, date, date, integer, text, text
) to authenticated;

create or replace function public.update_assistant_scheduled_job(
  p_org_id uuid,
  p_job_id uuid,
  p_expected_version integer,
  p_patch jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  membership_row public.memberships;
  job_row public.assistant_scheduled_jobs;
  next_name text;
  next_prompt text;
  next_schedule_type text;
  next_status text;
  next_run_at_input timestamptz;
  next_frequency text;
  next_interval smallint;
  next_weekdays smallint[];
  next_dom smallint;
  next_moy smallint;
  next_month_end_policy text;
  next_local_time time;
  next_tz text;
  next_start_on date;
  next_anchor_on date;
  next_end_on date;
  next_max_occ integer;
  next_delivery text;
  next_thread_mode text;
  schedule_changed boolean := false;
  computed_next timestamptz;
  user_active_count integer;
begin
  if actor_id is null then
    raise exception 'Authentication is required' using errcode = '42501';
  end if;

  if not private.has_org_role(p_org_id, array['owner', 'admin', 'member']) then
    raise exception 'Only owners, admins, and members can manage scheduled AI assistant jobs'
      using errcode = '42501';
  end if;

  select * into membership_row
  from public.memberships m
  where m.org_id = p_org_id
    and m.user_id = actor_id
    and m.status = 'active'
  limit 1;

  if membership_row.id is null then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  select * into job_row
  from public.assistant_scheduled_jobs j
  where j.id = p_job_id
    and j.org_id = p_org_id
    and j.owner_membership_id = membership_row.id
    and j.deleted_at is null
  for update;

  if not found then
    raise exception 'Scheduled job not found' using errcode = 'P0002';
  end if;

  if job_row.version is distinct from p_expected_version then
    raise exception 'Scheduled job version conflict' using errcode = 'P0001';
  end if;

  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception 'Update payload must be an object' using errcode = '22023';
  end if;

  next_name := case
    when p_patch ? 'name' then nullif(trim(coalesce(p_patch ->> 'name', '')), '')
    else job_row.name
  end;
  if next_name is null or char_length(next_name) > 160 then
    raise exception 'Job name must be between 1 and 160 characters' using errcode = '22023';
  end if;

  next_prompt := case
    when p_patch ? 'prompt' then nullif(trim(coalesce(p_patch ->> 'prompt', '')), '')
    else job_row.prompt
  end;
  if next_prompt is null or char_length(next_prompt) > 8000 then
    raise exception 'Job prompt must be between 1 and 8000 characters' using errcode = '22023';
  end if;

  next_schedule_type := coalesce(nullif(trim(p_patch ->> 'schedule_type'), ''), job_row.schedule_type);
  if next_schedule_type not in ('once', 'recurring') then
    raise exception 'schedule_type must be once or recurring' using errcode = '22023';
  end if;

  next_status := coalesce(nullif(trim(p_patch ->> 'status'), ''), job_row.status);
  if next_status not in ('active', 'paused', 'cancelled') then
    if next_status <> job_row.status then
      raise exception 'status must be active, paused, or cancelled' using errcode = '22023';
    end if;
  end if;

  next_run_at_input := case
    when p_patch ? 'run_at' then nullif(p_patch ->> 'run_at', '')::timestamptz
    else job_row.run_at
  end;
  next_frequency := case
    when p_patch ? 'frequency' then nullif(trim(p_patch ->> 'frequency'), '')
    else job_row.frequency
  end;
  next_interval := case
    when p_patch ? 'interval_count' and p_patch ->> 'interval_count' is not null
    then (p_patch ->> 'interval_count')::smallint
    else job_row.interval_count
  end;
  if p_patch ? 'weekdays' then
    if p_patch -> 'weekdays' is null or jsonb_typeof(p_patch -> 'weekdays') = 'null' then
      next_weekdays := null;
    elsif jsonb_typeof(p_patch -> 'weekdays') = 'array' then
      select coalesce(array_agg((val)::smallint), array[]::smallint[])
      into next_weekdays
      from jsonb_array_elements_text(p_patch -> 'weekdays') as val;
    else
      raise exception 'weekdays must be an array of integers 1..7' using errcode = '22023';
    end if;
  else
    next_weekdays := job_row.weekdays;
  end if;

  next_dom := case
    when p_patch ? 'day_of_month' then nullif(p_patch ->> 'day_of_month', '')::smallint
    else job_row.day_of_month
  end;
  next_moy := case
    when p_patch ? 'month_of_year' then nullif(p_patch ->> 'month_of_year', '')::smallint
    else job_row.month_of_year
  end;
  next_month_end_policy := coalesce(
    nullif(trim(p_patch ->> 'month_end_policy'), ''),
    job_row.month_end_policy
  );
  next_local_time := case
    when p_patch ? 'local_run_time' and nullif(trim(p_patch ->> 'local_run_time'), '') is not null
    then (p_patch ->> 'local_run_time')::time
    else job_row.local_run_time
  end;
  next_tz := coalesce(nullif(trim(p_patch ->> 'timezone'), ''), job_row.timezone);
  next_start_on := case
    when p_patch ? 'start_on' then nullif(p_patch ->> 'start_on', '')::date
    else job_row.start_on
  end;
  next_anchor_on := coalesce(next_start_on, job_row.anchor_on);
  next_end_on := case
    when p_patch ? 'end_on' then nullif(p_patch ->> 'end_on', '')::date
    else job_row.end_on
  end;
  next_max_occ := case
    when p_patch ? 'max_occurrences' then nullif(p_patch ->> 'max_occurrences', '')::integer
    else job_row.max_occurrences
  end;
  next_delivery := coalesce(nullif(trim(p_patch ->> 'delivery_channel'), ''), job_row.delivery_channel);
  next_thread_mode := coalesce(nullif(trim(p_patch ->> 'thread_mode'), ''), job_row.thread_mode);

  if next_delivery not in ('auto', 'in_app', 'email', 'both') then
    raise exception 'delivery_channel must be auto, in_app, email, or both' using errcode = '22023';
  end if;
  if next_thread_mode not in ('reuse_thread', 'new_thread') then
    raise exception 'thread_mode must be reuse_thread or new_thread' using errcode = '22023';
  end if;

  schedule_changed := (
    p_patch ? 'schedule_type'
    or p_patch ? 'run_at'
    or p_patch ? 'frequency'
    or p_patch ? 'interval_count'
    or p_patch ? 'weekdays'
    or p_patch ? 'day_of_month'
    or p_patch ? 'month_of_year'
    or p_patch ? 'month_end_policy'
    or p_patch ? 'local_run_time'
    or p_patch ? 'timezone'
    or p_patch ? 'start_on'
    or p_patch ? 'end_on'
    or p_patch ? 'max_occurrences'
  );

  if next_status = 'active' and (job_row.status <> 'active' or schedule_changed or job_row.next_run_at is null) then
    if job_row.status <> 'active' then
      select count(*)::integer into user_active_count
      from public.assistant_scheduled_jobs j
      where j.org_id = p_org_id
        and j.owner_membership_id = membership_row.id
        and j.deleted_at is null
        and j.status = 'active';
      if user_active_count >= 25 then
        raise exception 'Maximum of 25 active scheduled jobs per member reached' using errcode = '22023';
      end if;
    end if;

    if next_schedule_type = 'once' then
      if next_run_at_input is null or next_run_at_input <= now() - interval '1 minute' then
        raise exception 'run_at must be in the future when activating a one-time job' using errcode = '22023';
      end if;
      computed_next := next_run_at_input;
    else
      next_start_on := coalesce(next_start_on, (now() at time zone next_tz)::date);
      next_anchor_on := coalesce(next_anchor_on, next_start_on);
      if next_frequency = 'weekly' and (next_weekdays is null or array_length(next_weekdays, 1) is null) then
        next_weekdays := array[extract(isodow from next_start_on)::smallint];
      end if;
      if next_frequency in ('monthly', 'yearly') and next_dom is null then
        next_dom := extract(day from next_start_on)::smallint;
      end if;
      if next_frequency = 'yearly' and next_moy is null then
        next_moy := extract(month from next_start_on)::smallint;
      end if;
      computed_next := private.compute_assistant_job_next_run_at(
        'recurring',
        next_run_at_input,
        next_frequency,
        next_interval,
        next_anchor_on,
        next_start_on,
        next_end_on,
        next_tz,
        next_local_time,
        next_dom,
        next_weekdays,
        next_moy,
        next_month_end_policy,
        now()
      );
      if computed_next is null then
        raise exception 'Schedule does not produce any future run time' using errcode = '22023';
      end if;
    end if;
  elsif next_status in ('paused', 'cancelled', 'completed') then
    computed_next := null;
  else
    computed_next := job_row.next_run_at;
  end if;

  update public.assistant_scheduled_jobs
  set
    name = next_name,
    prompt = next_prompt,
    schedule_type = next_schedule_type,
    status = next_status,
    run_at = next_run_at_input,
    frequency = case when next_schedule_type = 'recurring' then next_frequency else null end,
    interval_count = next_interval,
    weekdays = case when next_schedule_type = 'recurring' then next_weekdays else null end,
    day_of_month = case when next_schedule_type = 'recurring' then next_dom else null end,
    month_of_year = case when next_schedule_type = 'recurring' then next_moy else null end,
    month_end_policy = next_month_end_policy,
    local_run_time = next_local_time,
    timezone = next_tz,
    start_on = case when next_schedule_type = 'recurring' then next_start_on else null end,
    anchor_on = case when next_schedule_type = 'recurring' then next_anchor_on else null end,
    end_on = case when next_schedule_type = 'recurring' then next_end_on else null end,
    max_occurrences = next_max_occ,
    delivery_channel = next_delivery,
    thread_mode = next_thread_mode,
    next_run_at = computed_next,
    consecutive_failures = case when next_status = 'active' and job_row.status <> 'active' then 0 else consecutive_failures end,
    paused_at = case when next_status = 'paused' then coalesce(paused_at, now()) when next_status = 'active' then null else paused_at end,
    cancelled_at = case when next_status = 'cancelled' then coalesce(cancelled_at, now()) else cancelled_at end,
    updated_by = actor_id
  where id = job_row.id
  returning * into job_row;

  return to_jsonb(job_row);
end;
$$;

revoke all on function public.update_assistant_scheduled_job(uuid, uuid, integer, jsonb)
  from public, anon;
grant execute on function public.update_assistant_scheduled_job(uuid, uuid, integer, jsonb)
  to authenticated;

create or replace function public.delete_assistant_scheduled_job(
  p_org_id uuid,
  p_job_id uuid,
  p_expected_version integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  membership_row public.memberships;
  job_row public.assistant_scheduled_jobs;
begin
  if actor_id is null then
    raise exception 'Authentication is required' using errcode = '42501';
  end if;

  if not private.has_org_role(p_org_id, array['owner', 'admin', 'member']) then
    raise exception 'Only owners, admins, and members can delete scheduled AI assistant jobs'
      using errcode = '42501';
  end if;

  select * into membership_row
  from public.memberships m
  where m.org_id = p_org_id
    and m.user_id = actor_id
    and m.status = 'active'
  limit 1;

  if membership_row.id is null then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  select * into job_row
  from public.assistant_scheduled_jobs j
  where j.id = p_job_id
    and j.org_id = p_org_id
    and j.owner_membership_id = membership_row.id
    and j.deleted_at is null
  for update;

  if not found then
    raise exception 'Scheduled job not found' using errcode = 'P0002';
  end if;

  if job_row.version is distinct from p_expected_version then
    raise exception 'Scheduled job version conflict' using errcode = 'P0001';
  end if;

  update public.assistant_scheduled_jobs
  set
    deleted_at = now(),
    status = 'cancelled',
    next_run_at = null,
    cancelled_at = coalesce(cancelled_at, now()),
    lease_holder = null,
    lease_expires_at = null,
    updated_by = actor_id
  where id = job_row.id
  returning * into job_row;

  return jsonb_build_object('deleted', true, 'id', job_row.id);
end;
$$;

revoke all on function public.delete_assistant_scheduled_job(uuid, uuid, integer)
  from public, anon;
grant execute on function public.delete_assistant_scheduled_job(uuid, uuid, integer)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Service-role scheduler claiming, completion & notification RPCs
-- ---------------------------------------------------------------------------

create or replace function public.claim_due_assistant_jobs(
  p_limit integer default 5,
  p_claimed_by text default 'cron',
  p_lease_seconds integer default 180
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  lim integer := greatest(least(coalesce(p_limit, 5), 20), 1);
  lease_secs integer := greatest(least(coalesce(p_lease_seconds, 180), 600), 30);
  holder text := coalesce(nullif(btrim(p_claimed_by), ''), 'cron');
  job_row public.assistant_scheduled_jobs;
  owner_rec record;
  occ_key text;
  run_row public.assistant_job_runs;
  claimed_list jsonb := '[]'::jsonb;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  -- Reap stale running runs whose job lease has expired so crashed workers never stall jobs.
  update public.assistant_job_runs r
  set
    status = 'failed',
    error_code = 'LEASE_EXPIRED',
    error_message = 'Execution timed out before completion',
    completed_at = now(),
    updated_at = now()
  from public.assistant_scheduled_jobs j
  where r.job_id = j.id
    and r.status = 'running'
    and j.lease_expires_at is not null
    and j.lease_expires_at <= now();

  update public.assistant_scheduled_jobs j
  set
    lease_holder = null,
    lease_expires_at = null
  where j.lease_expires_at is not null
    and j.lease_expires_at <= now();

  for job_row in
    select *
    from public.assistant_scheduled_jobs j
    where j.deleted_at is null
      and j.status = 'active'
      and j.next_run_at is not null
      and j.next_run_at <= now()
      and (j.lease_expires_at is null or j.lease_expires_at <= now())
    order by j.next_run_at asc, j.id asc
    for update skip locked
    limit lim
  loop
    -- Verify owner membership is still active and has an allowed role (owner/admin/member).
    select
      m.id as membership_id,
      m.user_id,
      m.role,
      coalesce(p.display_name, u.email, 'Member') as display_name,
      lower(trim(u.email)) as email
    into owner_rec
    from public.memberships m
    join public.organisations o on o.id = m.org_id
    join auth.users u on u.id = m.user_id
    left join public.profiles p on p.id = m.user_id
    where m.id = job_row.owner_membership_id
      and m.org_id = job_row.org_id
      and m.status = 'active'
      and o.deleted_at is null
      and m.role in ('owner', 'admin', 'member')
    limit 1;

    if owner_rec.membership_id is null then
      update public.assistant_scheduled_jobs
      set
        status = 'paused',
        next_run_at = null,
        paused_at = coalesce(paused_at, now()),
        last_run_status = 'skipped',
        last_error_message = 'Paused automatically because the job owner is no longer an active member with scheduling permissions',
        lease_holder = null,
        lease_expires_at = null
      where id = job_row.id;
      continue;
    end if;

    occ_key := 'scheduled:' || to_char(job_row.next_run_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');

    begin
      insert into public.assistant_job_runs (
        org_id, job_id, owner_membership_id,
        occurrence_key, trigger, scheduled_for,
        status, claimed_by
      )
      values (
        job_row.org_id, job_row.id, job_row.owner_membership_id,
        occ_key, 'scheduled', job_row.next_run_at,
        'running', holder
      )
      returning * into run_row;
    exception
      when unique_violation then
        -- Already claimed/processed for this occurrence; advance next_run_at cleanly if needed.
        continue;
    end;

    update public.assistant_scheduled_jobs
    set
      lease_holder = holder,
      lease_expires_at = now() + make_interval(secs => lease_secs),
      last_run_status = 'running'
    where id = job_row.id;

    claimed_list := claimed_list || jsonb_build_array(
      jsonb_build_object(
        'run_id', run_row.id,
        'occurrence_key', occ_key,
        'scheduled_for', job_row.next_run_at,
        'trigger', 'scheduled',
        'job', to_jsonb(job_row),
        'owner', jsonb_build_object(
          'membership_id', owner_rec.membership_id,
          'user_id', owner_rec.user_id,
          'role', owner_rec.role,
          'display_name', owner_rec.display_name,
          'email', owner_rec.email
        )
      )
    );
  end loop;

  return claimed_list;
end;
$$;

revoke all on function public.claim_due_assistant_jobs(integer, text, integer)
  from public, anon, authenticated;
grant execute on function public.claim_due_assistant_jobs(integer, text, integer)
  to service_role;

create or replace function public.claim_manual_assistant_job(
  p_org_id uuid,
  p_job_id uuid,
  p_owner_membership_id uuid,
  p_claimed_by text default 'manual',
  p_lease_seconds integer default 180
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  lease_secs integer := greatest(least(coalesce(p_lease_seconds, 180), 600), 30);
  holder text := coalesce(nullif(btrim(p_claimed_by), ''), 'manual');
  job_row public.assistant_scheduled_jobs;
  owner_rec record;
  occ_key text := 'manual:' || gen_random_uuid()::text;
  run_row public.assistant_job_runs;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  select * into job_row
  from public.assistant_scheduled_jobs j
  where j.id = p_job_id
    and j.org_id = p_org_id
    and j.owner_membership_id = p_owner_membership_id
    and j.deleted_at is null
  for update;

  if not found then
    raise exception 'Scheduled job not found' using errcode = 'P0002';
  end if;

  if job_row.lease_expires_at is not null and job_row.lease_expires_at > now() then
    raise exception 'Scheduled job is already running' using errcode = '23505';
  end if;

  select
    m.id as membership_id,
    m.user_id,
    m.role,
    coalesce(p.display_name, u.email, 'Member') as display_name,
    lower(trim(u.email)) as email
  into owner_rec
  from public.memberships m
  join public.organisations o on o.id = m.org_id
  join auth.users u on u.id = m.user_id
  left join public.profiles p on p.id = m.user_id
  where m.id = job_row.owner_membership_id
    and m.org_id = job_row.org_id
    and m.status = 'active'
    and o.deleted_at is null
    and m.role in ('owner', 'admin', 'member')
  limit 1;

  if owner_rec.membership_id is null then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  insert into public.assistant_job_runs (
    org_id, job_id, owner_membership_id,
    occurrence_key, trigger, scheduled_for,
    status, claimed_by
  )
  values (
    job_row.org_id, job_row.id, job_row.owner_membership_id,
    occ_key, 'manual', now(),
    'running', holder
  )
  returning * into run_row;

  update public.assistant_scheduled_jobs
  set
    lease_holder = holder,
    lease_expires_at = now() + make_interval(secs => lease_secs),
    last_run_status = 'running'
  where id = job_row.id;

  return jsonb_build_object(
    'run_id', run_row.id,
    'occurrence_key', occ_key,
    'scheduled_for', run_row.scheduled_for,
    'trigger', 'manual',
    'job', to_jsonb(job_row),
    'owner', jsonb_build_object(
      'membership_id', owner_rec.membership_id,
      'user_id', owner_rec.user_id,
      'role', owner_rec.role,
      'display_name', owner_rec.display_name,
      'email', owner_rec.email
    )
  );
end;
$$;

revoke all on function public.claim_manual_assistant_job(uuid, uuid, uuid, text, integer)
  from public, anon, authenticated;
grant execute on function public.claim_manual_assistant_job(uuid, uuid, uuid, text, integer)
  to service_role;

create or replace function public.complete_assistant_job_run(
  p_run_id uuid,
  p_status text,
  p_summary_preview text default null,
  p_assistant_thread_id uuid default null,
  p_assistant_message_id uuid default null,
  p_tool_calls_used text[] default '{}'::text[],
  p_blocked_tools text[] default '{}'::text[],
  p_in_app_notified boolean default false,
  p_email_sent boolean default false,
  p_email_run_id uuid default null,
  p_delivery_warning text default null,
  p_error_code text default null,
  p_error_message text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  run_row public.assistant_job_runs;
  job_row public.assistant_scheduled_jobs;
  next_count integer;
  next_failures integer;
  next_at timestamptz;
  next_status text;
  auto_paused boolean := false;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if p_status not in ('completed', 'failed', 'skipped') then
    raise exception 'Invalid run completion status' using errcode = '22023';
  end if;

  select * into run_row
  from public.assistant_job_runs r
  where r.id = p_run_id
  for update;

  if not found then
    raise exception 'Job run not found' using errcode = 'P0002';
  end if;

  update public.assistant_job_runs
  set
    status = p_status,
    completed_at = now(),
    summary_preview = left(nullif(btrim(coalesce(p_summary_preview, '')), ''), 1000),
    assistant_thread_id = coalesce(p_assistant_thread_id, assistant_thread_id),
    assistant_message_id = coalesce(p_assistant_message_id, assistant_message_id),
    tool_calls_used = coalesce(p_tool_calls_used, '{}'::text[]),
    blocked_tools = coalesce(p_blocked_tools, '{}'::text[]),
    in_app_notified = coalesce(p_in_app_notified, false),
    email_sent = coalesce(p_email_sent, false),
    email_run_id = p_email_run_id,
    delivery_warning = left(nullif(btrim(coalesce(p_delivery_warning, '')), ''), 500),
    error_code = left(nullif(btrim(coalesce(p_error_code, '')), ''), 120),
    error_message = left(nullif(btrim(coalesce(p_error_message, '')), ''), 500),
    updated_at = now()
  where id = run_row.id
  returning * into run_row;

  select * into job_row
  from public.assistant_scheduled_jobs j
  where j.id = run_row.job_id
  for update;

  if not found then
    return jsonb_build_object('run', to_jsonb(run_row));
  end if;

  next_count := job_row.run_count + case when p_status = 'completed' then 1 else 0 end;
  next_failures := case
    when p_status = 'failed' then job_row.consecutive_failures + 1
    when p_status = 'completed' then 0
    else job_row.consecutive_failures
  end;

  next_status := job_row.status;
  next_at := job_row.next_run_at;

  -- Only advance schedule state for scheduled triggers (manual test runs leave the schedule intact).
  if run_row.trigger = 'scheduled' and job_row.status = 'active' then
    if job_row.schedule_type = 'once' then
      if p_status = 'completed' then
        next_status := 'completed';
        next_at := null;
      elsif next_failures >= 3 then
        next_status := 'paused';
        next_at := null;
        auto_paused := true;
      else
        -- Retry one-time job in 5 minutes up to 3 attempts.
        next_at := now() + interval '5 minutes';
      end if;
    else
      if next_failures >= 3 then
        next_status := 'paused';
        next_at := null;
        auto_paused := true;
      elsif job_row.max_occurrences is not null and next_count >= job_row.max_occurrences then
        next_status := 'completed';
        next_at := null;
      else
        next_at := private.compute_assistant_job_next_run_at(
          'recurring',
          job_row.run_at,
          job_row.frequency,
          job_row.interval_count,
          job_row.anchor_on,
          job_row.start_on,
          job_row.end_on,
          job_row.timezone,
          job_row.local_run_time,
          job_row.day_of_month,
          job_row.weekdays,
          job_row.month_of_year,
          job_row.month_end_policy,
          greatest(coalesce(run_row.scheduled_for, now()), now())
        );
        if next_at is null then
          next_status := 'completed';
        end if;
      end if;
    end if;
  end if;

  update public.assistant_scheduled_jobs
  set
    status = next_status,
    next_run_at = next_at,
    last_run_at = now(),
    last_run_status = p_status,
    last_error_message = case
      when p_status = 'failed' then left(nullif(btrim(coalesce(p_error_message, '')), ''), 500)
      when p_status = 'completed' then null
      else last_error_message
    end,
    run_count = next_count,
    consecutive_failures = next_failures,
    assistant_thread_id = case
      when job_row.thread_mode = 'reuse_thread' and p_assistant_thread_id is not null
      then p_assistant_thread_id
      else job_row.assistant_thread_id
    end,
    paused_at = case when auto_paused then now() else paused_at end,
    completed_at = case when next_status = 'completed' then coalesce(completed_at, now()) else completed_at end,
    lease_holder = null,
    lease_expires_at = null
  where id = job_row.id
  returning * into job_row;

  return jsonb_build_object(
    'run', to_jsonb(run_row),
    'job', to_jsonb(job_row),
    'auto_paused', auto_paused
  );
end;
$$;

revoke all on function public.complete_assistant_job_run(
  uuid, text, text, uuid, uuid, text[], text[], boolean, boolean, uuid, text, text, text
) from public, anon, authenticated;
grant execute on function public.complete_assistant_job_run(
  uuid, text, text, uuid, uuid, text[], text[], boolean, boolean, uuid, text, text, text
) to service_role;

create or replace function public.create_assistant_job_notification(
  p_org_id uuid,
  p_recipient_membership_id uuid,
  p_kind text,
  p_run_id uuid,
  p_title text,
  p_body text default null,
  p_payload jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if p_kind not in ('assistant.job_completed', 'assistant.job_failed') then
    raise exception 'Invalid assistant job notification kind' using errcode = '22023';
  end if;

  return private.create_user_notification(
    p_org_id,
    p_recipient_membership_id,
    p_kind,
    'assistant_job_run',
    p_run_id,
    p_title,
    p_body,
    coalesce(p_payload, '{}'::jsonb)
  );
end;
$$;

revoke all on function public.create_assistant_job_notification(
  uuid, uuid, text, uuid, text, text, jsonb
) from public, anon, authenticated;
grant execute on function public.create_assistant_job_notification(
  uuid, uuid, text, uuid, text, text, jsonb
) to service_role;
