-- Editable timeline notes with optimistic concurrency (`version`) and audit trail (`audit_events`).
-- System-generated events (`actor_type = 'system'`, `kind = 'conversion'`, `source_type is not null`)
-- remain strictly immutable. Authors and org owners/admins (including MCP API keys with
-- matching role/ownership) may edit user/agent-posted timeline notes; every edit stamps
-- `updated_at`/`updated_by_*` and appends a `timeline_event.updated` row to `public.audit_events`
-- with `before_data` and `after_data`.

set search_path = public, extensions, pg_catalog;

-- ---------------------------------------------------------------------------
-- 1. Add edit metadata & optimistic concurrency version to timeline_events
-- ---------------------------------------------------------------------------

alter table public.timeline_events
  add column if not exists updated_at timestamptz,
  add column if not exists updated_by_type text,
  add column if not exists updated_by_id uuid,
  add column if not exists version integer not null default 1;

alter table public.timeline_events
  drop constraint if exists timeline_events_updated_by_type_check;

alter table public.timeline_events
  add constraint timeline_events_updated_by_type_check
  check (
    updated_by_type is null
    or updated_by_type in ('user', 'agent', 'api_key', 'system')
  );

alter table public.timeline_events
  drop constraint if exists timeline_events_version_check;

alter table public.timeline_events
  add constraint timeline_events_version_check
  check (version > 0);

-- ---------------------------------------------------------------------------
-- 2. RPC: update_timeline_event (JWT user + service_role API key + audit log)
-- ---------------------------------------------------------------------------

create or replace function public.update_timeline_event(
  p_org_id uuid,
  p_event_id uuid,
  p_expected_version integer default null,
  p_title text default null,
  p_body text default null,
  p_has_body boolean default false,
  p_kind text default null,
  p_payload jsonb default null,
  p_actor_type text default null,
  p_actor_id uuid default null
)
returns public.timeline_events
language plpgsql
security definer
set search_path = ''
as $$
declare
  jwt_uid uuid := auth.uid();
  actor_type_resolved text;
  actor_id_resolved uuid;
  actor_role text;
  api_key_creator uuid;
  existing_row public.timeline_events;
  updated_row public.timeline_events;
  next_title text;
  next_body text;
  next_kind text;
  next_payload jsonb;
  can_edit boolean := false;
begin
  -- 1. Resolve & authorize caller (JWT user or service_role org API key).
  if p_actor_type is null then
    if jwt_uid is null then
      raise exception 'Authentication is required'
        using errcode = '42501';
    end if;

    select m.role::text
      into actor_role
    from public.memberships m
    join public.organisations o on o.id = m.org_id
    where m.org_id = p_org_id
      and m.user_id = jwt_uid
      and m.status = 'active'
      and o.deleted_at is null
    limit 1;

    if actor_role is null or actor_role not in ('owner', 'admin', 'member') then
      raise exception 'Forbidden'
        using errcode = '42501';
    end if;

    actor_type_resolved := 'user';
    actor_id_resolved := jwt_uid;
  elsif p_actor_type = 'api_key' then
    if auth.role() is distinct from 'service_role' then
      raise exception 'Forbidden'
        using errcode = '42501';
    end if;

    if p_actor_id is null then
      raise exception 'API key actor_id is required'
        using errcode = '22023';
    end if;

    select ak.role::text, ak.created_by
      into actor_role, api_key_creator
    from public.api_keys ak
    where ak.id = p_actor_id
      and ak.org_id = p_org_id
      and ak.revoked_at is null
      and ak.deleted_at is null
      and (ak.expires_at is null or ak.expires_at > now());

    if actor_role is null then
      raise exception 'API key not found'
        using errcode = 'P0002';
    end if;

    if actor_role not in ('owner', 'admin', 'member') then
      raise exception 'Forbidden'
        using errcode = '42501';
    end if;

    actor_type_resolved := 'api_key';
    actor_id_resolved := p_actor_id;
  elsif p_actor_type = 'user' then
    -- Autonomous agent runner acting on behalf of a verified user under service_role.
    if auth.role() is distinct from 'service_role' then
      raise exception 'Forbidden'
        using errcode = '42501';
    end if;

    if p_actor_id is null then
      raise exception 'User actor_id is required'
        using errcode = '22023';
    end if;

    select m.role::text
      into actor_role
    from public.memberships m
    join public.organisations o on o.id = m.org_id
    where m.org_id = p_org_id
      and m.user_id = p_actor_id
      and m.status = 'active'
      and o.deleted_at is null
    limit 1;

    if actor_role is null or actor_role not in ('owner', 'admin', 'member') then
      raise exception 'Forbidden'
        using errcode = '42501';
    end if;

    actor_type_resolved := 'user';
    actor_id_resolved := p_actor_id;
  else
    raise exception 'Invalid actor_type'
      using errcode = '22023';
  end if;

  -- 2. Lock target timeline event.
  select * into existing_row
  from public.timeline_events te
  where te.id = p_event_id
    and te.org_id = p_org_id
  for update;

  if not found then
    raise exception 'Timeline event not found'
      using errcode = 'P0002';
  end if;

  -- 3. Keep system-generated & lifecycle/source-backed events strictly immutable.
  if existing_row.kind = 'conversion'
    or existing_row.actor_type = 'system'
    or existing_row.source_type is not null
  then
    raise exception 'System-generated timeline events cannot be edited'
      using errcode = '42501';
  end if;

  -- 4. Ownership / role check: owners & admins can edit any manual note;
  --    members can edit their own notes (or notes created by an API key they created).
  if actor_role in ('owner', 'admin') then
    can_edit := true;
  elsif actor_type_resolved = 'user' then
    if existing_row.actor_type = 'user' and existing_row.actor_id = actor_id_resolved then
      can_edit := true;
    elsif existing_row.actor_type = 'api_key' and existing_row.actor_id is not null then
      select exists (
        select 1
        from public.api_keys ak
        where ak.id = existing_row.actor_id
          and ak.org_id = p_org_id
          and ak.created_by = actor_id_resolved
      ) into can_edit;
    end if;
  elsif actor_type_resolved = 'api_key' then
    if existing_row.actor_type = 'api_key' and existing_row.actor_id = actor_id_resolved then
      can_edit := true;
    elsif api_key_creator is not null
      and existing_row.actor_type = 'user'
      and existing_row.actor_id = api_key_creator
    then
      can_edit := true;
    end if;
  end if;

  if not can_edit then
    raise exception 'Only the note author or an organisation owner/admin can edit this timeline note'
      using errcode = '42501';
  end if;

  -- 5. Optimistic concurrency check.
  if p_expected_version is not null and existing_row.version is distinct from p_expected_version then
    raise exception 'Timeline event version conflict'
      using errcode = 'P0001';
  end if;

  -- 6. Validate updated fields.
  next_title := case
    when p_title is not null then btrim(p_title)
    else existing_row.title
  end;
  if next_title is null or char_length(next_title) < 1 or char_length(next_title) > 200 then
    raise exception 'Invalid title'
      using errcode = '22023';
  end if;

  next_body := case
    when coalesce(p_has_body, false) then nullif(btrim(coalesce(p_body, '')), '')
    else existing_row.body
  end;
  if next_body is not null and char_length(next_body) > 20000 then
    raise exception 'Invalid body'
      using errcode = '22023';
  end if;

  next_kind := coalesce(p_kind, existing_row.kind);
  if next_kind not in (
    'note', 'email', 'call', 'payment', 'document', 'status', 'meeting', 'task'
  ) then
    raise exception 'Invalid timeline kind'
      using errcode = '22023';
  end if;

  next_payload := coalesce(p_payload, existing_row.payload);
  if next_payload is null or jsonb_typeof(next_payload) <> 'object' then
    raise exception 'Invalid payload'
      using errcode = '22023';
  end if;

  if next_payload ? 'mentions' then
    if jsonb_typeof(next_payload -> 'mentions') <> 'array' then
      raise exception 'Invalid mentions payload'
        using errcode = '22023';
    end if;
    if jsonb_array_length(next_payload -> 'mentions') > 20 then
      raise exception 'Too many mentions'
        using errcode = '22023';
    end if;
  end if;

  -- 7. Apply update.
  update public.timeline_events
  set
    title = next_title,
    body = next_body,
    kind = next_kind,
    payload = next_payload,
    updated_at = now(),
    updated_by_type = actor_type_resolved,
    updated_by_id = actor_id_resolved,
    version = existing_row.version + 1
  where id = existing_row.id
  returning * into updated_row;

  -- 8. Record before/after snapshot in append-only audit_events.
  perform private.append_audit_event(
    p_org_id,
    actor_type_resolved,
    actor_id_resolved,
    'timeline_event.updated',
    'timeline_event',
    updated_row.id,
    null,
    null,
    null,
    jsonb_build_object(
      'kind', existing_row.kind,
      'title', existing_row.title,
      'body', existing_row.body,
      'payload', existing_row.payload,
      'version', existing_row.version
    ),
    jsonb_build_object(
      'kind', updated_row.kind,
      'title', updated_row.title,
      'body', updated_row.body,
      'payload', updated_row.payload,
      'version', updated_row.version
    ),
    jsonb_build_object(
      'entity_type', existing_row.entity_type,
      'entity_id', existing_row.entity_id,
      'original_actor_type', existing_row.actor_type,
      'original_actor_id', existing_row.actor_id
    )
  );

  -- Fan out notifications for any newly mentioned teammates (deduped by notification key).
  if p_payload is not null and actor_type_resolved = 'user' then
    perform private.fanout_timeline_mentions(updated_row);
  end if;

  return updated_row;
end;
$$;

revoke all on function public.update_timeline_event(
  uuid, uuid, integer, text, text, boolean, text, jsonb, text, uuid
) from public, anon;

grant execute on function public.update_timeline_event(
  uuid, uuid, integer, text, text, boolean, text, jsonb, text, uuid
) to authenticated, service_role;
