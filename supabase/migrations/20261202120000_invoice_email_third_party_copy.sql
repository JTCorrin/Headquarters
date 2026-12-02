-- Automatic separate third-party (e.g. accountant) invoice copy email settings
-- on org_invoice_email_accounts, plus service-role audit recording RPC.

set search_path = public, extensions, pg_catalog;

-- ---------------------------------------------------------------------------
-- Columns & constraints
-- ---------------------------------------------------------------------------

alter table public.org_invoice_email_accounts
  add column if not exists copy_enabled boolean not null default false,
  add column if not exists copy_recipients text[] not null default '{}',
  add column if not exists copy_subject_template text not null default
    'Copy: Invoice {{invoice_number}} for {{client_name}} ({{org_name}})',
  add column if not exists copy_body_template text not null default
    E'Hello,\n\nA copy of invoice {{invoice_number}} sent to {{client_name}} is attached for your records.\n\nIssue date: {{issue_on}}\nDue date: {{due_on}}\nTotal: {{total}}\n\nSent automatically by {{org_name}}.';

alter table public.org_invoice_email_accounts
  drop constraint if exists org_invoice_email_accounts_copy_recipients_max_check,
  add constraint org_invoice_email_accounts_copy_recipients_max_check
    check (coalesce(array_length(copy_recipients, 1), 0) <= 5),
  drop constraint if exists org_invoice_email_accounts_copy_enabled_recipients_check,
  add constraint org_invoice_email_accounts_copy_enabled_recipients_check
    check (not copy_enabled or coalesce(array_length(copy_recipients, 1), 0) >= 1),
  drop constraint if exists org_invoice_email_accounts_copy_subject_template_check,
  add constraint org_invoice_email_accounts_copy_subject_template_check
    check (char_length(copy_subject_template) between 1 and 500),
  drop constraint if exists org_invoice_email_accounts_copy_body_template_check,
  add constraint org_invoice_email_accounts_copy_body_template_check
    check (char_length(copy_body_template) between 1 and 10000);

grant select (
  copy_enabled,
  copy_recipients,
  copy_subject_template,
  copy_body_template
) on table public.org_invoice_email_accounts to authenticated;

-- ---------------------------------------------------------------------------
-- Public JSON helper
-- ---------------------------------------------------------------------------

create or replace function private.org_invoice_email_account_public_json(
  p_row public.org_invoice_email_accounts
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
    'from_address', p_row.from_address,
    'from_name', p_row.from_name,
    'reply_to', p_row.reply_to,
    'smtp_host', p_row.smtp_host,
    'smtp_port', p_row.smtp_port,
    'smtp_security', p_row.smtp_security,
    'username', p_row.username,
    'status', p_row.status,
    'subject_template', p_row.subject_template,
    'body_template', p_row.body_template,
    'copy_enabled', p_row.copy_enabled,
    'copy_recipients', to_jsonb(coalesce(p_row.copy_recipients, '{}'::text[])),
    'copy_subject_template', p_row.copy_subject_template,
    'copy_body_template', p_row.copy_body_template,
    'last_tested_at', p_row.last_tested_at,
    'last_error_code', p_row.last_error_code,
    'last_error_message', p_row.last_error_message,
    'credentials_configured', (p_row.secret_ref is not null),
    'credentials_updated_at', p_row.credentials_updated_at,
    'version', p_row.version,
    'created_at', p_row.created_at,
    'updated_at', p_row.updated_at
  );
$$;

revoke all on function private.org_invoice_email_account_public_json(
  public.org_invoice_email_accounts
) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Upsert RPC (replace 11-arg with 15-arg defaulted to avoid overload ambiguity)
-- ---------------------------------------------------------------------------

drop function if exists public.upsert_org_invoice_email_account(
  uuid, text, text, text, text, integer, text, text, text, text, text
);

create or replace function public.upsert_org_invoice_email_account(
  p_org_id uuid,
  p_from_address text,
  p_from_name text,
  p_reply_to text,
  p_smtp_host text,
  p_smtp_port integer,
  p_smtp_security text,
  p_username text,
  p_password text default null,
  p_subject_template text default null,
  p_body_template text default null,
  p_copy_enabled boolean default false,
  p_copy_recipients text[] default '{}',
  p_copy_subject_template text default null,
  p_copy_body_template text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  existing public.org_invoice_email_accounts;
  result_row public.org_invoice_email_accounts;
  new_secret uuid;
  old_secret uuid;
  v_from text;
  v_from_name text;
  v_reply text;
  v_host text;
  v_security text;
  v_username text;
  v_subject text;
  v_body text;
  v_copy_enabled boolean := coalesce(p_copy_enabled, false);
  v_copy_recipients text[] := '{}'::text[];
  v_copy_raw text;
  v_copy_clean text;
  v_copy_subject text;
  v_copy_body text;
begin
  if actor_id is null then
    raise exception 'Authentication is required' using errcode = '42501';
  end if;
  if not private.has_org_role(p_org_id, array['owner']) then
    raise exception 'Only owners can manage invoice email' using errcode = '42501';
  end if;

  v_from := lower(trim(coalesce(p_from_address, '')));
  if v_from !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or char_length(v_from) > 320 then
    raise exception 'from_address is invalid' using errcode = '22023';
  end if;

  v_from_name := nullif(trim(coalesce(p_from_name, '')), '');
  if v_from_name is not null and char_length(v_from_name) > 120 then
    raise exception 'from_name is too long' using errcode = '22023';
  end if;

  v_reply := nullif(lower(trim(coalesce(p_reply_to, ''))), '');
  if v_reply is not null then
    if v_reply !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or char_length(v_reply) > 320 then
      raise exception 'reply_to is invalid' using errcode = '22023';
    end if;
  end if;

  v_host := trim(coalesce(p_smtp_host, ''));
  if char_length(v_host) < 1 or char_length(v_host) > 255 then
    raise exception 'smtp_host is required' using errcode = '22023';
  end if;

  if p_smtp_port is null or p_smtp_port < 1 or p_smtp_port > 65535 then
    raise exception 'smtp_port is invalid' using errcode = '22023';
  end if;

  v_security := lower(trim(coalesce(p_smtp_security, 'tls')));
  if v_security not in ('tls', 'starttls', 'none') then
    raise exception 'smtp_security is invalid' using errcode = '22023';
  end if;

  v_username := trim(coalesce(p_username, ''));
  if char_length(v_username) < 1 or char_length(v_username) > 320 then
    raise exception 'username is required' using errcode = '22023';
  end if;

  v_subject := coalesce(
    nullif(trim(p_subject_template), ''),
    'Invoice {{invoice_number}} from {{org_name}}'
  );
  if char_length(v_subject) > 500 then
    raise exception 'subject_template is too long' using errcode = '22023';
  end if;

  v_body := coalesce(
    nullif(p_body_template, ''),
    E'Hello,\n\nPlease find attached invoice {{invoice_number}} for {{client_name}}.\n\nTotal due: {{total}}\nDue date: {{due_on}}\n\nThank you.'
  );
  if char_length(v_body) > 10000 then
    raise exception 'body_template is too long' using errcode = '22023';
  end if;

  if p_copy_recipients is not null then
    foreach v_copy_raw in array p_copy_recipients loop
      v_copy_clean := lower(trim(coalesce(v_copy_raw, '')));
      if v_copy_clean = '' then
        continue;
      end if;
      if v_copy_clean !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or char_length(v_copy_clean) > 320 then
        raise exception 'copy_recipients contains an invalid email address' using errcode = '22023';
      end if;
      if not (v_copy_clean = any (v_copy_recipients)) then
        v_copy_recipients := array_append(v_copy_recipients, v_copy_clean);
      end if;
    end loop;
  end if;

  if coalesce(array_length(v_copy_recipients, 1), 0) > 5 then
    raise exception 'copy_recipients supports at most 5 email addresses' using errcode = '22023';
  end if;

  if v_copy_enabled and coalesce(array_length(v_copy_recipients, 1), 0) < 1 then
    raise exception 'At least one copy recipient email is required when third-party invoice copy is enabled'
      using errcode = '22023';
  end if;

  v_copy_subject := coalesce(
    nullif(trim(p_copy_subject_template), ''),
    'Copy: Invoice {{invoice_number}} for {{client_name}} ({{org_name}})'
  );
  if char_length(v_copy_subject) > 500 then
    raise exception 'copy_subject_template is too long' using errcode = '22023';
  end if;

  v_copy_body := coalesce(
    nullif(p_copy_body_template, ''),
    E'Hello,\n\nA copy of invoice {{invoice_number}} sent to {{client_name}} is attached for your records.\n\nIssue date: {{issue_on}}\nDue date: {{due_on}}\nTotal: {{total}}\n\nSent automatically by {{org_name}}.'
  );
  if char_length(v_copy_body) > 10000 then
    raise exception 'copy_body_template is too long' using errcode = '22023';
  end if;

  select * into existing
  from public.org_invoice_email_accounts
  where org_id = p_org_id
    and deleted_at is null
  for update;

  if existing.id is null then
    if p_password is null or char_length(p_password) < 1 then
      raise exception 'password is required when connecting invoice email'
        using errcode = '22023';
    end if;
    if char_length(p_password) > 512 then
      raise exception 'password is too long' using errcode = '22023';
    end if;

    new_secret := private.store_secret(p_password);

    insert into public.org_invoice_email_accounts (
      org_id, created_by, updated_by,
      from_address, from_name, reply_to,
      smtp_host, smtp_port, smtp_security, username, secret_ref,
      status, subject_template, body_template,
      copy_enabled, copy_recipients, copy_subject_template, copy_body_template,
      credentials_updated_at
    ) values (
      p_org_id, actor_id, actor_id,
      v_from, v_from_name, v_reply,
      v_host, p_smtp_port, v_security, v_username, new_secret,
      'active', v_subject, v_body,
      v_copy_enabled, v_copy_recipients, v_copy_subject, v_copy_body,
      now()
    )
    returning * into result_row;
  else
    old_secret := existing.secret_ref;
    if p_password is not null and char_length(p_password) > 0 then
      if char_length(p_password) > 512 then
        raise exception 'password is too long' using errcode = '22023';
      end if;
      new_secret := private.store_secret(p_password);
    else
      if old_secret is null then
        raise exception 'password is required when credentials are missing'
          using errcode = '22023';
      end if;
      new_secret := old_secret;
    end if;

    update public.org_invoice_email_accounts
    set
      from_address = v_from,
      from_name = v_from_name,
      reply_to = v_reply,
      smtp_host = v_host,
      smtp_port = p_smtp_port,
      smtp_security = v_security,
      username = v_username,
      secret_ref = new_secret,
      status = 'active',
      subject_template = v_subject,
      body_template = v_body,
      copy_enabled = v_copy_enabled,
      copy_recipients = v_copy_recipients,
      copy_subject_template = v_copy_subject,
      copy_body_template = v_copy_body,
      last_error_code = null,
      last_error_message = null,
      credentials_updated_at = case
        when new_secret is distinct from old_secret then now()
        else credentials_updated_at
      end,
      updated_by = actor_id,
      version = version + 1
    where id = existing.id
    returning * into result_row;

    if old_secret is not null and new_secret is distinct from old_secret then
      perform private.delete_secret(old_secret);
    end if;
  end if;

  return private.org_invoice_email_account_public_json(result_row);
end;
$$;

revoke all on function public.upsert_org_invoice_email_account(
  uuid, text, text, text, text, integer, text, text, text, text, text,
  boolean, text[], text, text
) from public, anon;
grant execute on function public.upsert_org_invoice_email_account(
  uuid, text, text, text, text, integer, text, text, text, text, text,
  boolean, text[], text, text
) to authenticated;

-- ---------------------------------------------------------------------------
-- Service-role credential read (includes third-party copy settings)
-- ---------------------------------------------------------------------------

create or replace function public.read_org_invoice_email_credentials(p_org_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing public.org_invoice_email_accounts;
  password text;
begin
  select * into existing
  from public.org_invoice_email_accounts
  where org_id = p_org_id
    and deleted_at is null;

  if existing.id is null then
    return null;
  end if;

  if existing.secret_ref is not null then
    password := private.read_secret(existing.secret_ref);
  end if;

  return jsonb_build_object(
    'id', existing.id,
    'from_address', existing.from_address,
    'from_name', existing.from_name,
    'reply_to', existing.reply_to,
    'smtp_host', existing.smtp_host,
    'smtp_port', existing.smtp_port,
    'smtp_security', existing.smtp_security,
    'username', existing.username,
    'password', password,
    'status', existing.status,
    'subject_template', existing.subject_template,
    'body_template', existing.body_template,
    'copy_enabled', existing.copy_enabled,
    'copy_recipients', to_jsonb(coalesce(existing.copy_recipients, '{}'::text[])),
    'copy_subject_template', existing.copy_subject_template,
    'copy_body_template', existing.copy_body_template
  );
end;
$$;

revoke all on function public.read_org_invoice_email_credentials(uuid)
  from public, anon, authenticated;
grant execute on function public.read_org_invoice_email_credentials(uuid)
  to service_role;

-- ---------------------------------------------------------------------------
-- Service-role audit helper for separate third-party invoice copy delivery
-- ---------------------------------------------------------------------------

create or replace function public.record_invoice_copy_email_audit(
  p_org_id uuid,
  p_invoice_id uuid,
  p_action text,
  p_metadata jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_org_id is null or p_invoice_id is null then
    raise exception 'org_id and invoice_id are required' using errcode = '22023';
  end if;
  if p_action not in ('invoice.copy_email_sent', 'invoice.copy_email_failed') then
    raise exception 'Invalid invoice copy email audit action' using errcode = '22023';
  end if;

  return private.append_audit_event(
    p_org_id,
    'system',
    null,
    p_action,
    'invoice',
    p_invoice_id,
    null,
    null,
    null,
    null,
    null,
    coalesce(p_metadata, '{}'::jsonb)
  );
end;
$$;

revoke all on function public.record_invoice_copy_email_audit(uuid, uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_invoice_copy_email_audit(uuid, uuid, text, jsonb)
  to service_role;
