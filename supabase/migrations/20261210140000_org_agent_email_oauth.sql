-- Org Agent Email OAuth (Microsoft 365 / Outlook + Google / Gmail):
-- Adds auth_mode + oauth_provider columns, CSRF state RPCs, OAuth token
-- upsert/refresh RPCs, and updates credential reads for SASL XOAUTH2.

set search_path = public, extensions, pg_catalog;

-- ---------------------------------------------------------------------------
-- 1. org_agent_email_accounts: auth_mode + oauth_provider
-- ---------------------------------------------------------------------------

alter table public.org_agent_email_accounts
  add column if not exists auth_mode text not null default 'password'
    check (auth_mode in ('password', 'oauth')),
  add column if not exists oauth_provider text
    check (
      oauth_provider is null
      or oauth_provider in ('microsoft', 'google')
    );

alter table public.org_agent_email_accounts
  drop constraint if exists org_agent_email_accounts_oauth_provider_mode_check;

alter table public.org_agent_email_accounts
  add constraint org_agent_email_accounts_oauth_provider_mode_check
  check (
    (auth_mode = 'password' and oauth_provider is null)
    or (auth_mode = 'oauth' and oauth_provider is not null)
  );

grant select (auth_mode, oauth_provider)
  on table public.org_agent_email_accounts to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Private OAuth CSRF state table
-- ---------------------------------------------------------------------------

create table if not exists private.org_agent_email_oauth_states (
  state text primary key,
  org_id uuid not null references public.organisations (id) on delete cascade,
  actor_user_id uuid not null,
  provider text not null check (provider in ('microsoft', 'google')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

revoke all on table private.org_agent_email_oauth_states from public, anon, authenticated;

create index if not exists org_agent_email_oauth_states_expires_idx
  on private.org_agent_email_oauth_states (expires_at);

-- ---------------------------------------------------------------------------
-- 3. Public JSON helper (adds auth_mode + oauth_provider)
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
    'auth_mode', p_row.auth_mode,
    'oauth_provider', p_row.oauth_provider,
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
    'imap_has_separate_password', (p_row.auth_mode = 'password' and p_row.imap_secret_ref is not null),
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
-- 4. Update password upsert to preserve OAuth when saving non-credential fields
-- ---------------------------------------------------------------------------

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
  v_next_auth_mode text := 'password';
  v_next_oauth_provider text := null;
  v_has_new_smtp_pw boolean := (p_smtp_password is not null and char_length(p_smtp_password) > 0);
  v_has_new_imap_pw boolean := (p_imap_password is not null and char_length(p_imap_password) > 0);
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
    if not v_has_new_smtp_pw then
      raise exception 'smtp_password is required when connecting agent email'
        using errcode = '22023';
    end if;
    if char_length(p_smtp_password) > 512 then
      raise exception 'smtp_password is too long' using errcode = '22023';
    end if;
    new_smtp_secret := private.store_secret(p_smtp_password);

    if v_has_new_imap_pw then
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
      auth_mode, oauth_provider,
      smtp_host, smtp_port, smtp_security, smtp_username, smtp_secret_ref,
      inbound_enabled, imap_host, imap_port, imap_security, imap_username, imap_secret_ref,
      sync_interval_minutes, inbound_instructions,
      status, credentials_updated_at
    ) values (
      p_org_id, actor_id, actor_id,
      v_email, v_display_name, v_reply,
      'password', null,
      v_smtp_host, p_smtp_port, v_smtp_security, v_smtp_username, new_smtp_secret,
      v_inbound, v_imap_host, v_imap_port, v_imap_security, v_imap_username, new_imap_secret,
      v_interval, v_instructions,
      'active', now()
    )
    returning * into result_row;
  else
    old_smtp_secret := existing.smtp_secret_ref;
    old_imap_secret := existing.imap_secret_ref;

    if v_has_new_smtp_pw then
      if char_length(p_smtp_password) > 512 then
        raise exception 'smtp_password is too long' using errcode = '22023';
      end if;
      new_smtp_secret := private.store_secret(p_smtp_password);
      v_next_auth_mode := 'password';
      v_next_oauth_provider := null;
    else
      if old_smtp_secret is null then
        raise exception 'smtp_password is required when credentials are missing'
          using errcode = '22023';
      end if;
      new_smtp_secret := old_smtp_secret;
      v_next_auth_mode := existing.auth_mode;
      v_next_oauth_provider := existing.oauth_provider;
    end if;

    if v_next_auth_mode = 'oauth' then
      new_imap_secret := null;
    elsif v_has_new_imap_pw then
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
      auth_mode = v_next_auth_mode,
      oauth_provider = v_next_oauth_provider,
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
        when v_has_new_smtp_pw or (v_next_auth_mode = 'password' and v_has_new_imap_pw)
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

-- ---------------------------------------------------------------------------
-- 5. OAuth state & upsert RPCs (Owner + Admin only)
-- ---------------------------------------------------------------------------

create or replace function public.create_org_agent_email_oauth_state(
  p_org_id uuid,
  p_state text,
  p_provider text,
  p_ttl_seconds integer default 600
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
begin
  if actor_id is null then
    raise exception 'Authentication is required' using errcode = '42501';
  end if;
  if not private.has_org_role(p_org_id, array['owner', 'admin']) then
    raise exception 'Only owners and admins can manage agent email' using errcode = '42501';
  end if;
  if p_state is null or char_length(trim(p_state)) < 16 then
    raise exception 'Invalid OAuth state' using errcode = '22023';
  end if;
  if p_provider is null or p_provider not in ('microsoft', 'google') then
    raise exception 'Invalid OAuth provider' using errcode = '22023';
  end if;

  delete from private.org_agent_email_oauth_states
  where expires_at < now()
     or (org_id = p_org_id and actor_user_id = actor_id);

  insert into private.org_agent_email_oauth_states (
    state, org_id, actor_user_id, provider, expires_at
  )
  values (
    trim(p_state),
    p_org_id,
    actor_id,
    p_provider,
    now() + make_interval(secs => greatest(coalesce(p_ttl_seconds, 600), 60))
  );
end;
$$;

revoke all on function public.create_org_agent_email_oauth_state(uuid, text, text, integer)
  from public, anon;
grant execute on function public.create_org_agent_email_oauth_state(uuid, text, text, integer)
  to authenticated;

create or replace function public.consume_org_agent_email_oauth_state(
  p_org_id uuid,
  p_state text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  state_row private.org_agent_email_oauth_states;
begin
  if actor_id is null then
    raise exception 'Authentication is required' using errcode = '42501';
  end if;
  if not private.has_org_role(p_org_id, array['owner', 'admin']) then
    raise exception 'Only owners and admins can manage agent email' using errcode = '42501';
  end if;

  select * into state_row
  from private.org_agent_email_oauth_states
  where state = trim(coalesce(p_state, ''))
  for update;

  if state_row.state is null then
    raise exception 'OAuth state not found' using errcode = 'P0002';
  end if;

  if state_row.expires_at < now() then
    delete from private.org_agent_email_oauth_states where state = state_row.state;
    raise exception 'OAuth state expired' using errcode = 'P0001';
  end if;

  if state_row.org_id is distinct from p_org_id
     or state_row.actor_user_id is distinct from actor_id then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  delete from private.org_agent_email_oauth_states where state = state_row.state;

  return jsonb_build_object(
    'org_id', state_row.org_id,
    'provider', state_row.provider
  );
end;
$$;

revoke all on function public.consume_org_agent_email_oauth_state(uuid, text)
  from public, anon;
grant execute on function public.consume_org_agent_email_oauth_state(uuid, text)
  to authenticated;

create or replace function public.upsert_org_agent_email_oauth(
  p_org_id uuid,
  p_provider text,
  p_token_blob text,
  p_email_address text,
  p_display_name text default null,
  p_smtp_host text default null,
  p_smtp_port integer default null,
  p_smtp_security text default null,
  p_imap_host text default null,
  p_imap_port integer default null,
  p_imap_security text default null,
  p_username text default null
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
  new_secret uuid;
  old_smtp_secret uuid;
  old_imap_secret uuid;
  v_email text;
  v_username text;
  v_display_name text;
  v_smtp_host text;
  v_smtp_port integer;
  v_smtp_security text;
  v_imap_host text;
  v_imap_port integer;
  v_imap_security text;
  v_reset_sync boolean := false;
begin
  if actor_id is null then
    raise exception 'Authentication is required' using errcode = '42501';
  end if;
  if not private.has_org_role(p_org_id, array['owner', 'admin']) then
    raise exception 'Only owners and admins can manage agent email' using errcode = '42501';
  end if;
  if p_provider is null or p_provider not in ('microsoft', 'google') then
    raise exception 'Invalid OAuth provider' using errcode = '22023';
  end if;
  if p_token_blob is null or char_length(trim(p_token_blob)) < 8 then
    raise exception 'OAuth token blob is required' using errcode = '22023';
  end if;

  v_email := lower(trim(coalesce(p_email_address, '')));
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or char_length(v_email) > 320 then
    raise exception 'Valid email address is required' using errcode = '22023';
  end if;

  if p_provider = 'microsoft' then
    v_smtp_host := coalesce(nullif(trim(p_smtp_host), ''), 'smtp.office365.com');
    v_smtp_port := coalesce(p_smtp_port, 587);
    v_smtp_security := coalesce(nullif(trim(p_smtp_security), ''), 'starttls');
    v_imap_host := coalesce(nullif(trim(p_imap_host), ''), 'outlook.office365.com');
    v_imap_port := coalesce(p_imap_port, 993);
    v_imap_security := coalesce(nullif(trim(p_imap_security), ''), 'tls');
  else
    v_smtp_host := coalesce(nullif(trim(p_smtp_host), ''), 'smtp.gmail.com');
    v_smtp_port := coalesce(p_smtp_port, 465);
    v_smtp_security := coalesce(nullif(trim(p_smtp_security), ''), 'tls');
    v_imap_host := coalesce(nullif(trim(p_imap_host), ''), 'imap.gmail.com');
    v_imap_port := coalesce(p_imap_port, 993);
    v_imap_security := coalesce(nullif(trim(p_imap_security), ''), 'tls');
  end if;

  v_username := coalesce(nullif(trim(p_username), ''), v_email);
  v_display_name := nullif(trim(coalesce(p_display_name, '')), '');

  select * into existing
  from public.org_agent_email_accounts
  where org_id = p_org_id
    and deleted_at is null
  for update;

  new_secret := private.store_secret(trim(p_token_blob));

  if existing.id is null then
    insert into public.org_agent_email_accounts (
      org_id, created_by, updated_by,
      email_address, display_name,
      auth_mode, oauth_provider,
      smtp_host, smtp_port, smtp_security, smtp_username, smtp_secret_ref,
      inbound_enabled, imap_host, imap_port, imap_security, imap_username, imap_secret_ref,
      sync_interval_minutes, status, credentials_updated_at
    )
    values (
      p_org_id, actor_id, actor_id,
      v_email, coalesce(v_display_name, 'Headquarters Assistant'),
      'oauth', p_provider,
      v_smtp_host, v_smtp_port, v_smtp_security, v_username, new_secret,
      false, v_imap_host, v_imap_port, v_imap_security, v_username, null,
      5, 'active', now()
    )
    returning * into result_row;
  else
    old_smtp_secret := existing.smtp_secret_ref;
    old_imap_secret := existing.imap_secret_ref;
    v_reset_sync := (
      existing.imap_host is distinct from v_imap_host
      or existing.imap_username is distinct from v_username
      or existing.email_address::text is distinct from v_email
    );

    update public.org_agent_email_accounts
    set
      email_address = v_email,
      display_name = coalesce(v_display_name, existing.display_name, 'Headquarters Assistant'),
      auth_mode = 'oauth',
      oauth_provider = p_provider,
      smtp_host = v_smtp_host,
      smtp_port = v_smtp_port,
      smtp_security = v_smtp_security,
      smtp_username = v_username,
      smtp_secret_ref = new_secret,
      imap_host = v_imap_host,
      imap_port = v_imap_port,
      imap_security = v_imap_security,
      imap_username = v_username,
      imap_secret_ref = null,
      status = 'active',
      last_error_code = null,
      last_error_message = null,
      credentials_updated_at = now(),
      sync_uidvalidity = case when v_reset_sync then null else sync_uidvalidity end,
      sync_high_uid = case when v_reset_sync then null else sync_high_uid end,
      sync_catchup_complete = case when v_reset_sync then false else sync_catchup_complete end,
      version = version + 1,
      updated_by = actor_id
    where id = existing.id
    returning * into result_row;

    if old_smtp_secret is not null and old_smtp_secret is distinct from new_secret then
      delete from private.integration_secrets where id = old_smtp_secret;
    end if;
    if old_imap_secret is not null then
      delete from private.integration_secrets where id = old_imap_secret;
    end if;
  end if;

  return private.org_agent_email_account_public_json(result_row);
end;
$$;

revoke all on function public.upsert_org_agent_email_oauth(
  uuid, text, text, text, text, text, integer, text, text, integer, text, text
) from public, anon;
grant execute on function public.upsert_org_agent_email_oauth(
  uuid, text, text, text, text, text, integer, text, text, integer, text, text
) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Service-role credential read & token refresh RPCs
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
  v_primary_secret text;
  v_imap_secret text;
begin
  select * into acct
  from public.org_agent_email_accounts
  where org_id = p_org_id
    and deleted_at is null;

  if acct.id is null then
    return null;
  end if;

  if acct.smtp_secret_ref is not null then
    v_primary_secret := private.read_secret(acct.smtp_secret_ref);
  end if;
  if acct.auth_mode = 'password' then
    if acct.imap_secret_ref is not null then
      v_imap_secret := private.read_secret(acct.imap_secret_ref);
    else
      v_imap_secret := v_primary_secret;
    end if;
  end if;

  return jsonb_build_object(
    'id', acct.id,
    'org_id', acct.org_id,
    'email_address', acct.email_address,
    'display_name', acct.display_name,
    'reply_to', acct.reply_to,
    'auth_mode', acct.auth_mode,
    'oauth_provider', acct.oauth_provider,
    'token_blob', case when acct.auth_mode = 'oauth' then v_primary_secret else null end,
    'smtp_host', acct.smtp_host,
    'smtp_port', acct.smtp_port,
    'smtp_security', acct.smtp_security,
    'smtp_username', acct.smtp_username,
    'smtp_password', case when acct.auth_mode = 'password' then v_primary_secret else null end,
    'inbound_enabled', acct.inbound_enabled,
    'imap_host', acct.imap_host,
    'imap_port', acct.imap_port,
    'imap_security', acct.imap_security,
    'imap_username', coalesce(acct.imap_username, acct.smtp_username),
    'imap_password', case when acct.auth_mode = 'password' then v_imap_secret else null end,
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

create or replace function public.update_org_agent_email_oauth_token_blob(
  p_org_id uuid,
  p_token_blob text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  acct public.org_agent_email_accounts;
  new_secret uuid;
  old_secret uuid;
begin
  if p_token_blob is null or char_length(trim(p_token_blob)) < 8 then
    raise exception 'OAuth token blob is required' using errcode = '22023';
  end if;

  select * into acct
  from public.org_agent_email_accounts
  where org_id = p_org_id
    and deleted_at is null
    and auth_mode = 'oauth'
  for update;

  if acct.id is null then
    return;
  end if;

  old_secret := acct.smtp_secret_ref;
  new_secret := private.store_secret(trim(p_token_blob));

  update public.org_agent_email_accounts
  set
    smtp_secret_ref = new_secret,
    credentials_updated_at = now()
  where id = acct.id;

  if old_secret is not null and old_secret is distinct from new_secret then
    delete from private.integration_secrets where id = old_secret;
  end if;
end;
$$;

revoke all on function public.update_org_agent_email_oauth_token_blob(uuid, text)
  from public, anon, authenticated;
grant execute on function public.update_org_agent_email_oauth_token_blob(uuid, text)
  to service_role;
