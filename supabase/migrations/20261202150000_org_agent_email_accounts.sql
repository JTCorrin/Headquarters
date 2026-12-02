-- Org-level Headquarters AI Agent Email mailbox (Owner/Admin managed).
-- Supports outbound SMTP sending from the AI Assistant (`send_agent_email`)
-- and optional inbound IMAP polling so verified org members can email the agent.
-- Secrets live in private.integration_secrets via secret_ref — never granted to clients.

set search_path = public, extensions, pg_catalog;

-- ---------------------------------------------------------------------------
-- 1. Agent email account table
-- ---------------------------------------------------------------------------

create table public.org_agent_email_accounts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organisations (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references public.profiles (id) on delete set null,
  updated_by uuid references public.profiles (id) on delete set null,
  deleted_at timestamptz,
  version integer not null default 1 check (version > 0),

  -- Agent identity & outbound SMTP
  email_address extensions.citext not null,
  display_name text,
  reply_to extensions.citext,
  smtp_host text not null,
  smtp_port integer not null check (smtp_port between 1 and 65535),
  smtp_security text not null default 'tls'
    check (smtp_security in ('tls', 'starttls', 'none')),
  smtp_username text not null,
  smtp_secret_ref uuid,

  -- Optional inbound IMAP reaction
  inbound_enabled boolean not null default false,
  imap_host text,
  imap_port integer check (imap_port is null or (imap_port between 1 and 65535)),
  imap_security text not null default 'tls'
    check (imap_security in ('tls', 'starttls', 'none')),
  imap_username text,
  imap_secret_ref uuid,
  sync_interval_minutes integer not null default 5
    check (sync_interval_minutes between 1 and 60),
  inbound_instructions text,

  -- Status & sync state
  status text not null default 'pending'
    check (status in ('pending', 'active', 'error', 'disabled')),
  last_tested_at timestamptz,
  last_error_code text,
  last_error_message text,
  credentials_updated_at timestamptz,

  sync_uidvalidity bigint,
  sync_high_uid bigint,
  sync_catchup_complete boolean not null default false,
  sync_lease_holder text,
  sync_lease_expires_at timestamptz,
  last_synced_at timestamptz,
  last_sync_error_code text,
  last_sync_error_message text,

  constraint org_agent_email_accounts_org_id_id_key unique (org_id, id),
  constraint org_agent_email_accounts_email_check
    check (char_length(email_address::text) between 3 and 320),
  constraint org_agent_email_accounts_smtp_host_check
    check (char_length(trim(smtp_host)) between 1 and 255),
  constraint org_agent_email_accounts_smtp_username_check
    check (char_length(trim(smtp_username)) between 1 and 320),
  constraint org_agent_email_accounts_instructions_check
    check (inbound_instructions is null or char_length(inbound_instructions) <= 2000)
);

create unique index org_agent_email_accounts_org_active_uidx
  on public.org_agent_email_accounts (org_id)
  where deleted_at is null;

create trigger org_agent_email_accounts_set_updated_at
before update on public.org_agent_email_accounts
for each row
execute function private.set_updated_at();

alter table public.org_agent_email_accounts enable row level security;

create policy org_agent_email_accounts_select_member
on public.org_agent_email_accounts
for select
to authenticated
using (
  deleted_at is null
  and private.has_org_role(
    org_id, array['owner', 'admin', 'member', 'readonly', 'billing']
  )
);

revoke all on table public.org_agent_email_accounts from public, anon, authenticated;
grant select (
  id, org_id, created_at, updated_at, created_by, updated_by, deleted_at, version,
  email_address, display_name, reply_to,
  smtp_host, smtp_port, smtp_security, smtp_username,
  inbound_enabled, imap_host, imap_port, imap_security, imap_username,
  sync_interval_minutes, inbound_instructions,
  status, last_tested_at, last_error_code, last_error_message, credentials_updated_at,
  last_synced_at, last_sync_error_code, last_sync_error_message
) on table public.org_agent_email_accounts to authenticated;
-- smtp_secret_ref and imap_secret_ref intentionally never granted.

-- ---------------------------------------------------------------------------
-- 2. Agent email runs (audit trail, deduplication & activity log)
-- ---------------------------------------------------------------------------

create table public.org_agent_email_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organisations (id) on delete cascade,
  account_id uuid not null,
  direction text not null check (direction in ('inbound', 'outbound')),
  provider_message_id text,
  in_reply_to_message_id text,
  outbound_message_id text,
  sender_email extensions.citext,
  recipient_emails text[] not null default '{}'::text[],
  matched_membership_id uuid references public.memberships (id) on delete set null,
  matched_role text,
  subject text,
  status text not null check (status in ('processing', 'replied', 'sent', 'ignored', 'failed')),
  ignore_reason text,
  tool_calls_used text[] not null default '{}'::text[],
  blocked_tools text[] not null default '{}'::text[],
  assistant_thread_id uuid references public.assistant_threads (id) on delete set null,
  error_message text,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  constraint org_agent_email_runs_account_fk
    foreign key (org_id, account_id)
    references public.org_agent_email_accounts (org_id, id)
    on delete cascade
);

create unique index org_agent_email_runs_inbound_dedupe_uidx
  on public.org_agent_email_runs (org_id, account_id, provider_message_id)
  where provider_message_id is not null and direction = 'inbound';

create index org_agent_email_runs_org_created_idx
  on public.org_agent_email_runs (org_id, created_at desc);

alter table public.org_agent_email_runs enable row level security;

create policy org_agent_email_runs_select_admin
on public.org_agent_email_runs
for select
to authenticated
using (
  private.has_org_role(org_id, array['owner', 'admin'])
);

revoke all on table public.org_agent_email_runs from public, anon, authenticated;
grant select on table public.org_agent_email_runs to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Public JSON helper
-- ---------------------------------------------------------------------------

create or replace function private.org_agent_email_account_public_json(
  p_row public.org_agent_email_accounts
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_row.id,
    'org_id', p_row.org_id,
    'email_address', p_row.email_address,
    'display_name', p_row.display_name,
    'reply_to', p_row.reply_to,
    'smtp_host', p_row.smtp_host,
    'smtp_port', p_row.smtp_port,
    'smtp_security', p_row.smtp_security,
    'smtp_username', p_row.smtp_username,
    'smtp_credentials_configured', (p_row.smtp_secret_ref is not null),
    'inbound_enabled', p_row.inbound_enabled,
    'imap_host', p_row.imap_host,
    'imap_port', p_row.imap_port,
    'imap_security', p_row.imap_security,
    'imap_username', p_row.imap_username,
    'imap_credentials_configured', (p_row.imap_secret_ref is not null or p_row.smtp_secret_ref is not null),
    'imap_has_separate_password', (p_row.imap_secret_ref is not null),
    'sync_interval_minutes', p_row.sync_interval_minutes,
    'inbound_instructions', p_row.inbound_instructions,
    'status', p_row.status,
    'last_tested_at', p_row.last_tested_at,
    'last_error_code', p_row.last_error_code,
    'last_error_message', p_row.last_error_message,
    'credentials_updated_at', p_row.credentials_updated_at,
    'last_synced_at', p_row.last_synced_at,
    'last_sync_error_code', p_row.last_sync_error_code,
    'last_sync_error_message', p_row.last_sync_error_message,
    'version', p_row.version,
    'created_at', p_row.created_at,
    'updated_at', p_row.updated_at
  );
$$;

revoke all on function private.org_agent_email_account_public_json(
  public.org_agent_email_accounts
) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. CRUD & Test RPCs (owner + admin mutate; all active org members read safe metadata)
-- ---------------------------------------------------------------------------

create or replace function public.get_org_agent_email_account(p_org_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  existing public.org_agent_email_accounts;
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '42501';
  end if;
  if not private.has_org_role(
    p_org_id, array['owner', 'admin', 'member', 'readonly', 'billing']
  ) then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  select * into existing
  from public.org_agent_email_accounts
  where org_id = p_org_id
    and deleted_at is null;

  if existing.id is null then
    return null;
  end if;

  return private.org_agent_email_account_public_json(existing);
end;
$$;

revoke all on function public.get_org_agent_email_account(uuid) from public, anon;
grant execute on function public.get_org_agent_email_account(uuid) to authenticated;

create or replace function public.upsert_org_agent_email_account(
  p_org_id uuid,
  p_email_address text,
  p_display_name text,
  p_reply_to text,
  p_smtp_host text,
  p_smtp_port integer,
  p_smtp_security text,
  p_smtp_username text,
  p_smtp_password text default null,
  p_inbound_enabled boolean default false,
  p_imap_host text default null,
  p_imap_port integer default null,
  p_imap_security text default 'tls',
  p_imap_username text default null,
  p_imap_password text default null,
  p_sync_interval_minutes integer default 5,
  p_inbound_instructions text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  existing public.org_agent_email_accounts;
  result_row public.org_agent_email_accounts;
  new_smtp_secret uuid;
  old_smtp_secret uuid;
  new_imap_secret uuid;
  old_imap_secret uuid;
  v_email text;
  v_display_name text;
  v_reply text;
  v_smtp_host text;
  v_smtp_security text;
  v_smtp_username text;
  v_inbound boolean := coalesce(p_inbound_enabled, false);
  v_imap_host text;
  v_imap_port integer;
  v_imap_security text;
  v_imap_username text;
  v_interval integer := coalesce(p_sync_interval_minutes, 5);
  v_instructions text;
  v_reset_sync boolean := false;
begin
  if actor_id is null then
    raise exception 'Authentication is required' using errcode = '42501';
  end if;
  if not private.has_org_role(p_org_id, array['owner', 'admin']) then
    raise exception 'Only owners and admins can manage agent email' using errcode = '42501';
  end if;

  v_email := lower(trim(coalesce(p_email_address, '')));
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or char_length(v_email) > 320 then
    raise exception 'email_address is invalid' using errcode = '22023';
  end if;

  v_display_name := nullif(trim(coalesce(p_display_name, '')), '');
  if v_display_name is not null and char_length(v_display_name) > 120 then
    raise exception 'display_name is too long' using errcode = '22023';
  end if;

  v_reply := nullif(lower(trim(coalesce(p_reply_to, ''))), '');
  if v_reply is not null then
    if v_reply !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or char_length(v_reply) > 320 then
      raise exception 'reply_to is invalid' using errcode = '22023';
    end if;
  end if;

  v_smtp_host := trim(coalesce(p_smtp_host, ''));
  if char_length(v_smtp_host) < 1 or char_length(v_smtp_host) > 255 then
    raise exception 'smtp_host is required' using errcode = '22023';
  end if;

  if p_smtp_port is null or p_smtp_port < 1 or p_smtp_port > 65535 then
    raise exception 'smtp_port is invalid' using errcode = '22023';
  end if;

  v_smtp_security := lower(trim(coalesce(p_smtp_security, 'tls')));
  if v_smtp_security not in ('tls', 'starttls', 'none') then
    raise exception 'smtp_security is invalid' using errcode = '22023';
  end if;

  v_smtp_username := trim(coalesce(p_smtp_username, ''));
  if char_length(v_smtp_username) < 1 or char_length(v_smtp_username) > 320 then
    raise exception 'smtp_username is required' using errcode = '22023';
  end if;

  v_imap_host := nullif(trim(coalesce(p_imap_host, '')), '');
  v_imap_port := p_imap_port;
  v_imap_security := lower(trim(coalesce(p_imap_security, 'tls')));
  if v_imap_security not in ('tls', 'starttls', 'none') then
    raise exception 'imap_security is invalid' using errcode = '22023';
  end if;
  v_imap_username := nullif(trim(coalesce(p_imap_username, '')), '');

  if v_inbound then
    if v_imap_host is null or char_length(v_imap_host) > 255 then
      raise exception 'imap_host is required when inbound reactions are enabled' using errcode = '22023';
    end if;
    if v_imap_port is null or v_imap_port < 1 or v_imap_port > 65535 then
      raise exception 'imap_port is required when inbound reactions are enabled' using errcode = '22023';
    end if;
    if v_imap_username is null then
      v_imap_username := v_smtp_username;
    end if;
  else
    if v_imap_host is not null and char_length(v_imap_host) > 255 then
      raise exception 'imap_host is too long' using errcode = '22023';
    end if;
    if v_imap_port is not null and (v_imap_port < 1 or v_imap_port > 65535) then
      raise exception 'imap_port is invalid' using errcode = '22023';
    end if;
  end if;

  if v_interval < 1 or v_interval > 60 then
    raise exception 'sync_interval_minutes must be between 1 and 60' using errcode = '22023';
  end if;

  v_instructions := nullif(trim(coalesce(p_inbound_instructions, '')), '');
  if v_instructions is not null and char_length(v_instructions) > 2000 then
    raise exception 'inbound_instructions is too long' using errcode = '22023';
  end if;

  select * into existing
  from public.org_agent_email_accounts
  where org_id = p_org_id
    and deleted_at is null
  for update;

  if existing.id is null then
    if p_smtp_password is null or char_length(p_smtp_password) < 1 then
      raise exception 'smtp_password is required when connecting agent email'
        using errcode = '22023';
    end if;
    if char_length(p_smtp_password) > 512 then
      raise exception 'smtp_password is too long' using errcode = '22023';
    end if;
    new_smtp_secret := private.store_secret(p_smtp_password);

    if p_imap_password is not null and char_length(p_imap_password) > 0 then
      if char_length(p_imap_password) > 512 then
        raise exception 'imap_password is too long' using errcode = '22023';
      end if;
      new_imap_secret := private.store_secret(p_imap_password);
    else
      new_imap_secret := null;
    end if;

    insert into public.org_agent_email_accounts (
      org_id, created_by, updated_by,
      email_address, display_name, reply_to,
      smtp_host, smtp_port, smtp_security, smtp_username, smtp_secret_ref,
      inbound_enabled, imap_host, imap_port, imap_security, imap_username, imap_secret_ref,
      sync_interval_minutes, inbound_instructions,
      status, credentials_updated_at
    ) values (
      p_org_id, actor_id, actor_id,
      v_email, v_display_name, v_reply,
      v_smtp_host, p_smtp_port, v_smtp_security, v_smtp_username, new_smtp_secret,
      v_inbound, v_imap_host, v_imap_port, v_imap_security, v_imap_username, new_imap_secret,
      v_interval, v_instructions,
      'active', now()
    )
    returning * into result_row;
  else
    old_smtp_secret := existing.smtp_secret_ref;
    if p_smtp_password is not null and char_length(p_smtp_password) > 0 then
      if char_length(p_smtp_password) > 512 then
        raise exception 'smtp_password is too long' using errcode = '22023';
      end if;
      new_smtp_secret := private.store_secret(p_smtp_password);
    else
      if old_smtp_secret is null then
        raise exception 'smtp_password is required when credentials are missing'
          using errcode = '22023';
      end if;
      new_smtp_secret := old_smtp_secret;
    end if;

    old_imap_secret := existing.imap_secret_ref;
    if p_imap_password is not null and char_length(p_imap_password) > 0 then
      if char_length(p_imap_password) > 512 then
        raise exception 'imap_password is too long' using errcode = '22023';
      end if;
      new_imap_secret := private.store_secret(p_imap_password);
    else
      new_imap_secret := old_imap_secret;
    end if;

    v_reset_sync := (
      existing.imap_host is distinct from v_imap_host
      or existing.imap_username is distinct from v_imap_username
      or existing.email_address::text is distinct from v_email
    );

    update public.org_agent_email_accounts
    set
      email_address = v_email,
      display_name = v_display_name,
      reply_to = v_reply,
      smtp_host = v_smtp_host,
      smtp_port = p_smtp_port,
      smtp_security = v_smtp_security,
      smtp_username = v_smtp_username,
      smtp_secret_ref = new_smtp_secret,
      inbound_enabled = v_inbound,
      imap_host = v_imap_host,
      imap_port = v_imap_port,
      imap_security = v_imap_security,
      imap_username = v_imap_username,
      imap_secret_ref = new_imap_secret,
      sync_interval_minutes = v_interval,
      inbound_instructions = v_instructions,
      status = 'active',
      last_error_code = null,
      last_error_message = null,
      credentials_updated_at = case
        when (p_smtp_password is not null and char_length(p_smtp_password) > 0)
          or (p_imap_password is not null and char_length(p_imap_password) > 0)
        then now()
        else credentials_updated_at
      end,
      sync_uidvalidity = case when v_reset_sync then null else sync_uidvalidity end,
      sync_high_uid = case when v_reset_sync then null else sync_high_uid end,
      sync_catchup_complete = case when v_reset_sync then false else sync_catchup_complete end,
      version = version + 1,
      updated_by = actor_id
    where id = existing.id
    returning * into result_row;

    if old_smtp_secret is not null and old_smtp_secret <> new_smtp_secret then
      delete from private.integration_secrets where id = old_smtp_secret;
    end if;
    if old_imap_secret is not null and old_imap_secret is distinct from new_imap_secret then
      delete from private.integration_secrets where id = old_imap_secret;
    end if;
  end if;

  return private.org_agent_email_account_public_json(result_row);
end;
$$;

revoke all on function public.upsert_org_agent_email_account(
  uuid, text, text, text, text, integer, text, text, text,
  boolean, text, integer, text, text, text, integer, text
) from public, anon;
grant execute on function public.upsert_org_agent_email_account(
  uuid, text, text, text, text, integer, text, text, text,
  boolean, text, integer, text, text, text, integer, text
) to authenticated;

create or replace function public.delete_org_agent_email_account(p_org_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  existing public.org_agent_email_accounts;
begin
  if actor_id is null then
    raise exception 'Authentication is required' using errcode = '42501';
  end if;
  if not private.has_org_role(p_org_id, array['owner', 'admin']) then
    raise exception 'Only owners and admins can manage agent email' using errcode = '42501';
  end if;

  select * into existing
  from public.org_agent_email_accounts
  where org_id = p_org_id
    and deleted_at is null
  for update;

  if existing.id is null then
    return jsonb_build_object('deleted', false);
  end if;

  update public.org_agent_email_accounts
  set
    deleted_at = now(),
    status = 'disabled',
    inbound_enabled = false,
    smtp_secret_ref = null,
    imap_secret_ref = null,
    sync_lease_holder = null,
    sync_lease_expires_at = null,
    version = version + 1,
    updated_by = actor_id
  where id = existing.id;

  if existing.smtp_secret_ref is not null then
    delete from private.integration_secrets where id = existing.smtp_secret_ref;
  end if;
  if existing.imap_secret_ref is not null then
    delete from private.integration_secrets where id = existing.imap_secret_ref;
  end if;

  return jsonb_build_object('deleted', true, 'id', existing.id);
end;
$$;

revoke all on function public.delete_org_agent_email_account(uuid) from public, anon;
grant execute on function public.delete_org_agent_email_account(uuid) to authenticated;

create or replace function public.record_org_agent_email_test(
  p_org_id uuid,
  p_ok boolean,
  p_error_code text default null,
  p_error_message text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  result_row public.org_agent_email_accounts;
begin
  if actor_id is null then
    raise exception 'Authentication is required' using errcode = '42501';
  end if;
  if not private.has_org_role(p_org_id, array['owner', 'admin']) then
    raise exception 'Only owners and admins can test agent email' using errcode = '42501';
  end if;

  update public.org_agent_email_accounts
  set
    status = case when coalesce(p_ok, false) then 'active' else 'error' end,
    last_tested_at = now(),
    last_error_code = case when coalesce(p_ok, false) then null else left(p_error_code, 120) end,
    last_error_message = case when coalesce(p_ok, false) then null else left(p_error_message, 500) end,
    updated_by = actor_id
  where org_id = p_org_id
    and deleted_at is null
  returning * into result_row;

  if result_row.id is null then
    raise exception 'Agent email is not configured' using errcode = 'P0002';
  end if;

  return private.org_agent_email_account_public_json(result_row);
end;
$$;

revoke all on function public.record_org_agent_email_test(uuid, boolean, text, text) from public, anon;
grant execute on function public.record_org_agent_email_test(uuid, boolean, text, text) to authenticated;

create or replace function public.list_org_agent_email_runs(
  p_org_id uuid,
  p_limit integer default 25
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  rows jsonb;
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '42501';
  end if;
  if not private.has_org_role(p_org_id, array['owner', 'admin']) then
    raise exception 'Only owners and admins can view agent email activity' using errcode = '42501';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', r.id,
        'org_id', r.org_id,
        'account_id', r.account_id,
        'direction', r.direction,
        'sender_email', r.sender_email,
        'recipient_emails', r.recipient_emails,
        'matched_membership_id', r.matched_membership_id,
        'matched_role', r.matched_role,
        'subject', r.subject,
        'status', r.status,
        'ignore_reason', r.ignore_reason,
        'tool_calls_used', r.tool_calls_used,
        'blocked_tools', r.blocked_tools,
        'assistant_thread_id', r.assistant_thread_id,
        'error_message', r.error_message,
        'created_at', r.created_at,
        'completed_at', r.completed_at
      )
      order by r.created_at desc, r.id desc
    ),
    '[]'::jsonb
  )
  into rows
  from (
    select *
    from public.org_agent_email_runs
    where org_id = p_org_id
    order by created_at desc, id desc
    limit v_limit
  ) r;

  return rows;
end;
$$;

revoke all on function public.list_org_agent_email_runs(uuid, integer) from public, anon;
grant execute on function public.list_org_agent_email_runs(uuid, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Member directory & email resolution RPCs
-- ---------------------------------------------------------------------------

create or replace function public.list_org_member_directory(p_org_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  caller_role text;
  rows jsonb;
begin
  if actor_id is not null then
    select m.role::text
    into caller_role
    from public.memberships m
    where m.org_id = p_org_id
      and m.user_id = actor_id
      and m.status = 'active'
    limit 1;

    if caller_role is null then
      raise exception 'Forbidden' using errcode = '42501';
    end if;

    -- Billing (accountant) members only see their own identity/email so they can
    -- ask the assistant to email reports to themselves without viewing CRM rosters.
    if caller_role = 'billing' then
      select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'membership_id', m.id,
            'user_id', m.user_id,
            'display_name', coalesce(p.display_name, u.email, 'Member'),
            'email', lower(trim(u.email)),
            'role', m.role,
            'job_title', m.job_title
          )
        ),
        '[]'::jsonb
      )
      into rows
      from public.memberships m
      join auth.users u on u.id = m.user_id
      left join public.profiles p on p.id = m.user_id
      where m.org_id = p_org_id
        and m.user_id = actor_id
        and m.status = 'active';
      return rows;
    end if;
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'membership_id', m.id,
        'user_id', m.user_id,
        'display_name', coalesce(p.display_name, u.email, 'Member'),
        'email', lower(trim(u.email)),
        'role', m.role,
        'job_title', m.job_title
      )
      order by lower(coalesce(p.display_name, u.email, '')), m.id
    ),
    '[]'::jsonb
  )
  into rows
  from public.memberships m
  join auth.users u on u.id = m.user_id
  left join public.profiles p on p.id = m.user_id
  where m.org_id = p_org_id
    and m.status = 'active';

  return rows;
end;
$$;

revoke all on function public.list_org_member_directory(uuid) from public, anon;
grant execute on function public.list_org_member_directory(uuid) to authenticated, service_role;

create or replace function public.resolve_org_member_by_email(
  p_org_id uuid,
  p_email text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  row_json jsonb;
begin
  if p_org_id is null or v_email = '' then
    return null;
  end if;

  select jsonb_build_object(
    'membership_id', m.id,
    'user_id', m.user_id,
    'role', m.role,
    'display_name', coalesce(p.display_name, u.email, 'Member'),
    'email', lower(trim(u.email))
  )
  into row_json
  from public.memberships m
  join auth.users u on u.id = m.user_id
  left join public.profiles p on p.id = m.user_id
  where m.org_id = p_org_id
    and m.status = 'active'
    and lower(trim(u.email)) = v_email
  limit 1;

  return row_json;
end;
$$;

revoke all on function public.resolve_org_member_by_email(uuid, text)
  from public, anon, authenticated;
grant execute on function public.resolve_org_member_by_email(uuid, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- 6. Service-role credential & sync lease RPCs (Edge cron & SMTP/IMAP workers)
-- ---------------------------------------------------------------------------

create or replace function public.read_org_agent_email_credentials(p_org_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  acct public.org_agent_email_accounts;
  v_smtp_pw text;
  v_imap_pw text;
begin
  select * into acct
  from public.org_agent_email_accounts
  where org_id = p_org_id
    and deleted_at is null;

  if acct.id is null then
    return null;
  end if;

  if acct.smtp_secret_ref is not null then
    v_smtp_pw := private.read_secret(acct.smtp_secret_ref);
  end if;
  if acct.imap_secret_ref is not null then
    v_imap_pw := private.read_secret(acct.imap_secret_ref);
  else
    v_imap_pw := v_smtp_pw;
  end if;

  return jsonb_build_object(
    'id', acct.id,
    'org_id', acct.org_id,
    'email_address', acct.email_address,
    'display_name', acct.display_name,
    'reply_to', acct.reply_to,
    'smtp_host', acct.smtp_host,
    'smtp_port', acct.smtp_port,
    'smtp_security', acct.smtp_security,
    'smtp_username', acct.smtp_username,
    'smtp_password', v_smtp_pw,
    'inbound_enabled', acct.inbound_enabled,
    'imap_host', acct.imap_host,
    'imap_port', acct.imap_port,
    'imap_security', acct.imap_security,
    'imap_username', coalesce(acct.imap_username, acct.smtp_username),
    'imap_password', v_imap_pw,
    'sync_interval_minutes', acct.sync_interval_minutes,
    'inbound_instructions', acct.inbound_instructions,
    'status', acct.status
  );
end;
$$;

revoke all on function public.read_org_agent_email_credentials(uuid)
  from public, anon, authenticated;
grant execute on function public.read_org_agent_email_credentials(uuid)
  to service_role;

create or replace function public.list_agent_email_accounts_due_for_sync(
  p_limit integer default 10
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 10), 1), 50);
  rows jsonb;
begin
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', a.id,
        'org_id', a.org_id,
        'email_address', a.email_address
      )
      order by coalesce(a.last_synced_at, '1970-01-01'::timestamptz) asc, a.id asc
    ),
    '[]'::jsonb
  )
  into rows
  from (
    select *
    from public.org_agent_email_accounts
    where deleted_at is null
      and status = 'active'
      and inbound_enabled = true
      and imap_host is not null
      and imap_port is not null
      and (smtp_secret_ref is not null or imap_secret_ref is not null)
      and (sync_lease_expires_at is null or sync_lease_expires_at < now())
      and (
        last_synced_at is null
        or last_synced_at <= now() - make_interval(mins => sync_interval_minutes)
      )
    order by coalesce(last_synced_at, '1970-01-01'::timestamptz) asc, id asc
    limit v_limit
  ) a;

  return rows;
end;
$$;

revoke all on function public.list_agent_email_accounts_due_for_sync(integer)
  from public, anon, authenticated;
grant execute on function public.list_agent_email_accounts_due_for_sync(integer)
  to service_role;

create or replace function public.claim_agent_email_sync_lease(
  p_account_id uuid,
  p_holder text,
  p_lease_seconds integer default 120
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  acct public.org_agent_email_accounts;
  v_seconds integer := least(greatest(coalesce(p_lease_seconds, 120), 30), 600);
begin
  select * into acct
  from public.org_agent_email_accounts
  where id = p_account_id
    and deleted_at is null
  for update;

  if acct.id is null then
    return jsonb_build_object('claimed', false, 'reason', 'not_found');
  end if;
  if not acct.inbound_enabled or acct.status <> 'active' then
    return jsonb_build_object('claimed', false, 'reason', 'disabled');
  end if;
  if acct.sync_lease_expires_at is not null and acct.sync_lease_expires_at > now() then
    return jsonb_build_object('claimed', false, 'reason', 'leased');
  end if;

  update public.org_agent_email_accounts
  set
    sync_lease_holder = p_holder,
    sync_lease_expires_at = now() + make_interval(secs => v_seconds)
  where id = acct.id
  returning * into acct;

  return jsonb_build_object(
    'claimed', true,
    'id', acct.id,
    'org_id', acct.org_id,
    'email_address', acct.email_address,
    'imap_host', acct.imap_host,
    'imap_port', acct.imap_port,
    'imap_security', acct.imap_security,
    'sync_uidvalidity', acct.sync_uidvalidity,
    'sync_high_uid', acct.sync_high_uid,
    'sync_catchup_complete', acct.sync_catchup_complete
  );
end;
$$;

revoke all on function public.claim_agent_email_sync_lease(uuid, text, integer)
  from public, anon, authenticated;
grant execute on function public.claim_agent_email_sync_lease(uuid, text, integer)
  to service_role;

create or replace function public.release_agent_email_sync_lease(
  p_account_id uuid,
  p_holder text,
  p_uidvalidity bigint default null,
  p_high_uid bigint default null,
  p_catchup_complete boolean default null,
  p_error_code text default null,
  p_error_message text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.org_agent_email_accounts
  set
    sync_lease_holder = null,
    sync_lease_expires_at = null,
    last_synced_at = now(),
    sync_uidvalidity = coalesce(p_uidvalidity, sync_uidvalidity),
    sync_high_uid = case
      when p_high_uid is not null and (sync_high_uid is null or p_high_uid > sync_high_uid)
      then p_high_uid
      else sync_high_uid
    end,
    sync_catchup_complete = coalesce(p_catchup_complete, sync_catchup_complete),
    last_sync_error_code = left(p_error_code, 120),
    last_sync_error_message = left(p_error_message, 500)
  where id = p_account_id
    and (sync_lease_holder = p_holder or sync_lease_holder is null);
end;
$$;

revoke all on function public.release_agent_email_sync_lease(
  uuid, text, bigint, bigint, boolean, text, text
) from public, anon, authenticated;
grant execute on function public.release_agent_email_sync_lease(
  uuid, text, bigint, bigint, boolean, text, text
) to service_role;
