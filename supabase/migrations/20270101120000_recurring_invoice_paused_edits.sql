-- Allow the same edits on paused schedules as on drafts. Keep the row lock,
-- version check and existing run history. Only resume computes the next run.

create or replace function public.save_recurring_schedule_draft(
  p_schedule_id uuid,
  p_org_id uuid,
  p_expected_version integer,
  p_payload jsonb,
  p_lines jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  schedule_row public.recurring_invoice_schedules;
  wd jsonb;
  recipients_input jsonb;
  billing_contact_id uuid;
  elem text;
  v_weekdays smallint[];
begin
  if actor_id is null then
    raise exception 'Authentication is required' using errcode = '42501';
  end if;
  if not private.has_org_role(p_org_id, array['owner', 'admin', 'member']) then
    raise exception 'This action is not permitted' using errcode = '42501';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Schedule payload must be an object' using errcode = '22023';
  end if;

  select * into schedule_row
  from public.recurring_invoice_schedules
  where id = p_schedule_id and org_id = p_org_id and deleted_at is null
  for update;

  if not found then
    raise exception 'Recurring schedule not found' using errcode = 'P0002';
  end if;
  if schedule_row.version is distinct from p_expected_version then
    raise exception 'Recurring schedule version conflict' using errcode = 'P0001';
  end if;
  if schedule_row.status not in ('draft', 'paused') then
    raise exception 'Only draft or paused recurring schedules can be edited. Pause an active schedule before editing.'
      using errcode = '22023';
  end if;

  if p_payload ? 'name' then
    schedule_row.name := nullif(trim(coalesce(p_payload ->> 'name', '')), '');
    if schedule_row.name is null then
      raise exception 'Schedule name must be between 1 and 200 characters' using errcode = '22023';
    end if;
  end if;
  if p_payload ? 'client_id' then
    schedule_row.client_id := nullif(p_payload ->> 'client_id', '')::uuid;
    if schedule_row.client_id is null or not exists (
      select 1 from public.clients
      where clients.id = schedule_row.client_id and clients.org_id = p_org_id and clients.deleted_at is null
    ) then
      raise exception 'Schedule client not found in organisation' using errcode = '22023';
    end if;
  end if;
  recipients_input := private.resolve_recipients_input(p_payload, false);
  if recipients_input is not null then
    billing_contact_id := null;
    if jsonb_array_length(recipients_input) > 0 then
      select n.contact_id into billing_contact_id
      from private.normalize_recipients_array(p_org_id, recipients_input) n
      where n.is_billing
      limit 1;
    end if;
    schedule_row.contact_id := billing_contact_id;
  end if;
  if p_payload ? 'owner_membership_id' then
    schedule_row.owner_membership_id := nullif(p_payload ->> 'owner_membership_id', '')::uuid;
  end if;
  if p_payload ? 'currency' then
    schedule_row.currency := upper(trim(p_payload ->> 'currency'))::char(3);
  end if;
  if p_payload ? 'frequency' then
    schedule_row.frequency := lower(trim(p_payload ->> 'frequency'));
  end if;
  if p_payload ? 'interval_count' then
    schedule_row.interval_count := (p_payload ->> 'interval_count')::smallint;
  end if;
  if p_payload ? 'start_on' then
    schedule_row.start_on := (p_payload ->> 'start_on')::date;
  end if;
  if p_payload ? 'anchor_on' then
    schedule_row.anchor_on := (p_payload ->> 'anchor_on')::date;
  end if;
  if p_payload ? 'end_on' then
    schedule_row.end_on := nullif(p_payload ->> 'end_on', '')::date;
  end if;
  if p_payload ? 'max_occurrences' then
    schedule_row.max_occurrences := nullif(p_payload ->> 'max_occurrences', '')::integer;
  end if;
  if p_payload ? 'timezone' then
    schedule_row.timezone := coalesce(nullif(trim(p_payload ->> 'timezone'), ''), schedule_row.timezone);
  end if;
  if p_payload ? 'local_run_time' then
    schedule_row.local_run_time := coalesce((p_payload ->> 'local_run_time')::time, schedule_row.local_run_time);
  end if;
  if p_payload ? 'due_days' then
    schedule_row.due_days := (p_payload ->> 'due_days')::smallint;
  end if;
  if p_payload ? 'month_end_policy' then
    schedule_row.month_end_policy := trim(p_payload ->> 'month_end_policy');
  end if;
  if p_payload ? 'delivery_mode' then
    schedule_row.delivery_mode := trim(p_payload ->> 'delivery_mode');
  end if;
  if p_payload ? 'pricing_mode' then
    schedule_row.pricing_mode := trim(p_payload ->> 'pricing_mode');
  end if;
  if p_payload ? 'catch_up_policy' then
    schedule_row.catch_up_policy := trim(p_payload ->> 'catch_up_policy');
  end if;
  if p_payload ? 'max_catch_up_runs' then
    schedule_row.max_catch_up_runs := (p_payload ->> 'max_catch_up_runs')::smallint;
  end if;
  if p_payload ? 'purchase_order_number' then
    schedule_row.purchase_order_number := nullif(trim(coalesce(p_payload ->> 'purchase_order_number', '')), '');
  end if;
  if p_payload ? 'payment_terms' then
    schedule_row.payment_terms := nullif(trim(coalesce(p_payload ->> 'payment_terms', '')), '');
  end if;
  if p_payload ? 'notes' then
    schedule_row.notes := nullif(trim(coalesce(p_payload ->> 'notes', '')), '');
  end if;
  if p_payload ? 'internal_notes' then
    schedule_row.internal_notes := nullif(trim(coalesce(p_payload ->> 'internal_notes', '')), '');
  end if;

  -- Normalize frequency-specific fields after possible frequency change
  if schedule_row.frequency = 'daily' then
    schedule_row.weekdays := null;
    schedule_row.day_of_month := null;
    schedule_row.month_of_year := null;
  elsif schedule_row.frequency = 'weekly' then
    schedule_row.day_of_month := null;
    schedule_row.month_of_year := null;
    if p_payload ? 'weekdays' or p_payload ? 'frequency' then
      wd := coalesce(p_payload -> 'weekdays', to_jsonb(schedule_row.weekdays));
      if wd is null or jsonb_typeof(wd) <> 'array' or jsonb_array_length(wd) < 1 then
        raise exception 'Weekly schedules require weekdays' using errcode = '22023';
      end if;
      v_weekdays := array[]::smallint[];
      for elem in select jsonb_array_elements_text(wd) loop
        v_weekdays := array_append(v_weekdays, elem::smallint);
      end loop;
      schedule_row.weekdays := v_weekdays;
    end if;
  elsif schedule_row.frequency = 'monthly' then
    schedule_row.weekdays := null;
    schedule_row.month_of_year := null;
    schedule_row.day_of_month := coalesce(
      (p_payload ->> 'day_of_month')::smallint,
      schedule_row.day_of_month,
      extract(day from schedule_row.anchor_on)::smallint
    );
  elsif schedule_row.frequency = 'yearly' then
    schedule_row.weekdays := null;
    schedule_row.day_of_month := coalesce(
      (p_payload ->> 'day_of_month')::smallint,
      schedule_row.day_of_month,
      extract(day from schedule_row.anchor_on)::smallint
    );
    schedule_row.month_of_year := coalesce(
      (p_payload ->> 'month_of_year')::smallint,
      schedule_row.month_of_year,
      extract(month from schedule_row.anchor_on)::smallint
    );
  end if;

  update public.recurring_invoice_schedules
  set
    name = schedule_row.name,
    client_id = schedule_row.client_id,
    contact_id = schedule_row.contact_id,
    owner_membership_id = schedule_row.owner_membership_id,
    currency = schedule_row.currency,
    frequency = schedule_row.frequency,
    interval_count = schedule_row.interval_count,
    anchor_on = schedule_row.anchor_on,
    weekdays = schedule_row.weekdays,
    day_of_month = schedule_row.day_of_month,
    month_of_year = schedule_row.month_of_year,
    month_end_policy = schedule_row.month_end_policy,
    timezone = schedule_row.timezone,
    local_run_time = schedule_row.local_run_time,
    start_on = schedule_row.start_on,
    end_on = schedule_row.end_on,
    max_occurrences = schedule_row.max_occurrences,
    due_days = schedule_row.due_days,
    delivery_mode = schedule_row.delivery_mode,
    pricing_mode = schedule_row.pricing_mode,
    catch_up_policy = schedule_row.catch_up_policy,
    max_catch_up_runs = schedule_row.max_catch_up_runs,
    purchase_order_number = schedule_row.purchase_order_number,
    payment_terms = schedule_row.payment_terms,
    notes = schedule_row.notes,
    internal_notes = schedule_row.internal_notes,
    rule_version = schedule_row.rule_version + 1,
    updated_by = actor_id
  where id = schedule_row.id;

  if p_lines is not null then
    perform private.replace_recurring_schedule_lines(
      p_org_id, schedule_row.id, actor_id, p_lines, schedule_row.currency
    );
  end if;

  if recipients_input is not null then
    perform private.replace_schedule_recipients(
      p_org_id, schedule_row.id, actor_id, recipients_input
    );
  end if;

  return private.recurring_schedule_document(schedule_row.id, p_org_id);
end;
$$;

create or replace function public.resume_recurring_schedule(
  p_schedule_id uuid,
  p_org_id uuid,
  p_expected_version integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  schedule_row public.recurring_invoice_schedules;
  next_at timestamptz;
begin
  if actor_id is null then
    raise exception 'Authentication is required' using errcode = '42501';
  end if;
  if not private.has_org_role(p_org_id, array['owner', 'admin', 'member']) then
    raise exception 'This action is not permitted' using errcode = '42501';
  end if;

  select * into schedule_row
  from public.recurring_invoice_schedules
  where id = p_schedule_id and org_id = p_org_id and deleted_at is null
  for update;
  if not found then
    raise exception 'Recurring schedule not found' using errcode = 'P0002';
  end if;
  if schedule_row.version is distinct from p_expected_version then
    raise exception 'Recurring schedule version conflict' using errcode = 'P0001';
  end if;
  if schedule_row.status <> 'paused' then
    raise exception 'Only paused recurring schedules can be resumed'
      using errcode = '22023';
  end if;

  -- Paused schedules can now change their lines and delivery settings.
  if not exists (
    select 1 from public.recurring_invoice_lines
    where schedule_id = schedule_row.id and org_id = p_org_id
      and deleted_at is null and active
  ) then
    raise exception 'Resuming requires at least one active line' using errcode = '22023';
  end if;

  if schedule_row.scheduled_occurrence_count >= schedule_row.max_occurrences then
    raise exception 'The schedule has already reached its maximum occurrences' using errcode = '22023';
  end if;

  if schedule_row.delivery_mode = 'auto_send'
    and not exists (
      select 1
      from public.org_invoice_email_accounts a
      where a.org_id = p_org_id
        and a.deleted_at is null
        and a.secret_ref is not null
        and a.status in ('active', 'error')
    )
  then
    raise exception
      'Auto-send requires organisation invoice email to be configured (Integrations → Email sending)'
      using errcode = '22023';
  end if;

  -- Catch-up policy is recorded on the schedule; missed invoices are not
  -- auto-generated until the cron wave.
  next_at := private.compute_recurring_next_run_at(
    schedule_row.frequency,
    schedule_row.interval_count,
    schedule_row.anchor_on,
    schedule_row.start_on,
    schedule_row.end_on,
    schedule_row.timezone,
    schedule_row.local_run_time,
    schedule_row.day_of_month,
    schedule_row.weekdays,
    schedule_row.month_of_year,
    schedule_row.month_end_policy,
    now()
  );
  if next_at is null then
    raise exception 'Could not compute next_run_at for resume'
      using errcode = '22023';
  end if;

  update public.recurring_invoice_schedules
  set
    status = 'active',
    next_run_at = next_at,
    paused_at = null,
    updated_by = actor_id
  where id = schedule_row.id;

  return private.recurring_schedule_document(schedule_row.id, p_org_id);
end;
$$;

create or replace function public.recurring_schedule_lifecycle_idempotent(
  p_command text,
  p_schedule_id uuid,
  p_org_id uuid,
  p_expected_version integer,
  p_idempotency_key_hash text,
  p_request_hash text,
  p_route text,
  p_ttl_seconds integer default 86400
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_existing public.api_idempotency_keys;
  v_expires_at timestamptz := now() + make_interval(secs => greatest(coalesce(p_ttl_seconds, 86400), 60));
  v_document jsonb;
  v_flat_data jsonb;
  v_response_headers jsonb;
  v_response_body jsonb;
  v_command text := lower(trim(coalesce(p_command, '')));
begin
  if v_actor_id is null then
    raise exception 'Authentication is required' using errcode = '42501';
  end if;
  if p_org_id is null
    or p_idempotency_key_hash is null
    or char_length(p_idempotency_key_hash) <> 64
    or p_request_hash is null
    or char_length(p_request_hash) <> 64
    or p_route is null
    or char_length(p_route) < 1
  then
    raise exception 'Idempotency claim parameters are invalid' using errcode = '22023';
  end if;
  if v_command not in ('activate', 'pause', 'resume', 'cancel') then
    raise exception 'Unsupported recurring lifecycle command' using errcode = '22023';
  end if;
  if not private.has_org_role(p_org_id, array['owner', 'admin', 'member']) then
    raise exception 'This action is not permitted' using errcode = '42501';
  end if;

  loop
    select * into v_existing
    from public.api_idempotency_keys
    where api_idempotency_keys.org_id = p_org_id
      and api_idempotency_keys.actor_type = 'user'
      and api_idempotency_keys.actor_id = v_actor_id
      and api_idempotency_keys.idempotency_key_hash = p_idempotency_key_hash
    for update;

    if found then
      if v_existing.expires_at > now() then
        if v_existing.request_hash is distinct from p_request_hash
          or v_existing.route is distinct from p_route
        then
          raise exception 'Idempotency-Key was reused with a different request payload'
            using errcode = '23505';
        end if;
        if v_existing.response_status is not null and v_existing.response_body is not null then
          return jsonb_build_object(
            'replay', true,
            'response_status', v_existing.response_status,
            'response_body', v_existing.response_body -> 'body',
            'response_headers', coalesce(v_existing.response_body -> 'headers', '{}'::jsonb)
          );
        end if;
        raise exception 'An identical request is already in progress' using errcode = '55000';
      end if;
      delete from public.api_idempotency_keys where id = v_existing.id;
    end if;

    begin
      insert into public.api_idempotency_keys (
        org_id, actor_type, actor_id, idempotency_key_hash, route, request_hash, expires_at
      ) values (
        p_org_id, 'user', v_actor_id, p_idempotency_key_hash, p_route, p_request_hash, v_expires_at
      );
      exit;
    exception
      when unique_violation then
        null;
    end;
  end loop;

  if v_command = 'activate' then
    v_document := public.activate_recurring_schedule(
      p_schedule_id, p_org_id, p_expected_version
    );
  elsif v_command = 'pause' then
    v_document := public.pause_recurring_schedule(
      p_schedule_id, p_org_id, p_expected_version
    );
  elsif v_command = 'resume' then
    v_document := public.resume_recurring_schedule(
      p_schedule_id, p_org_id, p_expected_version
    );
  else
    v_document := public.cancel_recurring_schedule(
      p_schedule_id, p_org_id, p_expected_version
    );
  end if;

  -- Keep the recipients in the returned document and idempotent replays.
  -- Otherwise a subsequent edit can replace them with an empty list.
  v_flat_data := coalesce(v_document -> 'schedule', '{}'::jsonb)
    || jsonb_build_object(
      'lines', coalesce(v_document -> 'lines', '[]'::jsonb),
      'recipients', coalesce(v_document -> 'recipients', '[]'::jsonb)
    );
  v_response_headers := jsonb_build_object(
    'etag', '"' || (v_flat_data ->> 'version') || '"'
  );
  v_response_body := jsonb_build_object(
    'status', 200,
    'body', jsonb_build_object('data', v_flat_data),
    'headers', v_response_headers
  );

  update public.api_idempotency_keys
  set
    response_status = 200,
    response_body = v_response_body,
    resource_type = 'recurring_invoice_schedule',
    resource_id = p_schedule_id
  where api_idempotency_keys.org_id = p_org_id
    and api_idempotency_keys.actor_type = 'user'
    and api_idempotency_keys.actor_id = v_actor_id
    and api_idempotency_keys.idempotency_key_hash = p_idempotency_key_hash;

  return jsonb_build_object(
    'replay', false,
    'response_status', 200,
    'response_body', v_response_body -> 'body',
    'response_headers', v_response_headers
  );
end;
$$;
