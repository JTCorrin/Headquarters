-- Add Microsoft 365 / Outlook Calendar ('microsoft') provider support.
-- Reuses calendar_connections Vault storage and XOR active-provider semantics.

-- ---------------------------------------------------------------------------
-- Schema constraint: allow google, microsoft, caldav
-- ---------------------------------------------------------------------------

alter table public.calendar_connections
  drop constraint if exists calendar_connections_provider_check;

alter table public.calendar_connections
  add constraint calendar_connections_provider_check
  check (provider in ('google', 'microsoft', 'caldav'));

-- ---------------------------------------------------------------------------
-- get_calendar_connection — allow 'microsoft' provider filter
-- ---------------------------------------------------------------------------

create or replace function public.get_calendar_connection(
  p_org_id uuid,
  p_provider text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  membership_row public.memberships;
  existing public.calendar_connections;
  provider_filter text := nullif(trim(coalesce(p_provider, '')), '');
begin
  if actor_id is null then
    raise exception 'Authentication is required'
      using errcode = '42501';
  end if;

  if not private.has_org_role(
    p_org_id,
    array['owner', 'admin', 'member', 'readonly']
  ) then
    raise exception 'Forbidden'
      using errcode = '42501';
  end if;

  select * into membership_row
  from public.memberships
  where memberships.org_id = p_org_id
    and memberships.user_id = actor_id
    and memberships.status = 'active';

  if membership_row.id is null then
    raise exception 'Forbidden'
      using errcode = '42501';
  end if;

  if provider_filter is not null then
    if provider_filter not in ('google', 'microsoft', 'caldav') then
      raise exception 'Invalid calendar provider'
        using errcode = '22023';
    end if;

    select * into existing
    from public.calendar_connections
    where calendar_connections.org_id = p_org_id
      and calendar_connections.membership_id = membership_row.id
      and calendar_connections.provider = provider_filter
      and calendar_connections.deleted_at is null;
  else
    -- Prefer the active push connection (XOR); else any remaining row.
    select * into existing
    from public.calendar_connections
    where calendar_connections.org_id = p_org_id
      and calendar_connections.membership_id = membership_row.id
      and calendar_connections.deleted_at is null
    order by
      case when calendar_connections.status = 'active' then 0 else 1 end,
      calendar_connections.updated_at desc
    limit 1;
  end if;

  if existing.id is null then
    return null;
  end if;

  return private.calendar_connection_status_json(existing);
end;
$$;

revoke all on function public.get_calendar_connection(uuid, text) from public, anon;
grant execute on function public.get_calendar_connection(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- OAuth token upsert — support 'google' and 'microsoft'; XOR-disable others
-- ---------------------------------------------------------------------------

drop function if exists public.upsert_calendar_connection_tokens(uuid, text, text, text, text);

create or replace function public.upsert_calendar_connection_tokens(
  p_org_id uuid,
  p_token_blob text,
  p_account_email text default null,
  p_external_account_id text default null,
  p_calendar_id text default 'primary',
  p_provider text default 'google'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  membership_row public.memberships;
  existing public.calendar_connections;
  new_secret uuid;
  old_secret uuid;
  result_row public.calendar_connections;
  v_provider text := coalesce(nullif(trim(coalesce(p_provider, '')), ''), 'google');
begin
  if actor_id is null then
    raise exception 'Authentication is required'
      using errcode = '42501';
  end if;

  if v_provider not in ('google', 'microsoft') then
    raise exception 'Invalid OAuth calendar provider'
      using errcode = '22023';
  end if;

  if p_token_blob is null or char_length(trim(p_token_blob)) < 8 then
    raise exception 'Token blob is required'
      using errcode = '22023';
  end if;

  if not private.has_org_role(
    p_org_id,
    array['owner', 'admin', 'member']
  ) then
    raise exception 'Forbidden'
      using errcode = '42501';
  end if;

  select * into membership_row
  from public.memberships
  where memberships.org_id = p_org_id
    and memberships.user_id = actor_id
    and memberships.status = 'active';

  if membership_row.id is null then
    raise exception 'Forbidden'
      using errcode = '42501';
  end if;

  select * into existing
  from public.calendar_connections
  where calendar_connections.org_id = p_org_id
    and calendar_connections.membership_id = membership_row.id
    and calendar_connections.provider = v_provider
    and calendar_connections.deleted_at is null
  for update;

  new_secret := private.store_secret(trim(p_token_blob));

  if existing.id is null then
    insert into public.calendar_connections (
      org_id,
      membership_id,
      provider,
      secret_ref,
      external_account_id,
      calendar_id,
      account_email,
      status,
      credentials_updated_at,
      created_by,
      updated_by
    ) values (
      p_org_id,
      membership_row.id,
      v_provider,
      new_secret,
      nullif(trim(coalesce(p_external_account_id, '')), ''),
      coalesce(nullif(trim(p_calendar_id), ''), 'primary'),
      nullif(trim(coalesce(p_account_email, '')), ''),
      'active',
      now(),
      actor_id,
      actor_id
    )
    returning * into result_row;
  else
    old_secret := existing.secret_ref;
    update public.calendar_connections
    set
      secret_ref = new_secret,
      external_account_id = coalesce(
        nullif(trim(coalesce(p_external_account_id, '')), ''),
        existing.external_account_id
      ),
      calendar_id = coalesce(nullif(trim(p_calendar_id), ''), existing.calendar_id, 'primary'),
      account_email = coalesce(
        nullif(trim(coalesce(p_account_email, '')), ''),
        existing.account_email
      ),
      status = 'active',
      last_error_code = null,
      credentials_updated_at = now(),
      updated_by = actor_id,
      version = existing.version + 1
    where calendar_connections.id = existing.id
    returning * into result_row;

    if old_secret is not null and old_secret is distinct from new_secret then
      perform private.delete_secret(old_secret);
    end if;
  end if;

  perform private.disable_other_calendar_providers(
    p_org_id,
    membership_row.id,
    v_provider
  );

  return private.calendar_connection_status_json(result_row);
end;
$$;

revoke all on function public.upsert_calendar_connection_tokens(uuid, text, text, text, text, text)
  from public, anon;
grant execute on function public.upsert_calendar_connection_tokens(uuid, text, text, text, text, text)
  to authenticated;

-- ---------------------------------------------------------------------------
-- disconnect_calendar_connection — allow 'microsoft'
-- ---------------------------------------------------------------------------

create or replace function public.disconnect_calendar_connection(
  p_org_id uuid,
  p_provider text default 'google'
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  membership_row public.memberships;
  existing public.calendar_connections;
  provider_filter text := nullif(trim(coalesce(p_provider, '')), '');
begin
  if actor_id is null then
    raise exception 'Authentication is required'
      using errcode = '42501';
  end if;

  if provider_filter is null or provider_filter not in ('google', 'microsoft', 'caldav') then
    raise exception 'Invalid calendar provider'
      using errcode = '22023';
  end if;

  if not private.has_org_role(
    p_org_id,
    array['owner', 'admin', 'member']
  ) then
    raise exception 'Forbidden'
      using errcode = '42501';
  end if;

  select * into membership_row
  from public.memberships
  where memberships.org_id = p_org_id
    and memberships.user_id = actor_id
    and memberships.status = 'active';

  if membership_row.id is null then
    raise exception 'Forbidden'
      using errcode = '42501';
  end if;

  select * into existing
  from public.calendar_connections
  where calendar_connections.org_id = p_org_id
    and calendar_connections.membership_id = membership_row.id
    and calendar_connections.provider = provider_filter
    and calendar_connections.deleted_at is null
  for update;

  if existing.id is null then
    raise exception 'Calendar connection not found'
      using errcode = 'P0002';
  end if;

  update public.calendar_connections
  set
    deleted_at = now(),
    secret_ref = null,
    status = 'disabled',
    updated_by = actor_id,
    version = existing.version + 1
  where calendar_connections.id = existing.id;

  if existing.secret_ref is not null then
    perform private.delete_secret(existing.secret_ref);
  end if;
end;
$$;

revoke all on function public.disconnect_calendar_connection(uuid, text) from public, anon;
grant execute on function public.disconnect_calendar_connection(uuid, text) to authenticated;
