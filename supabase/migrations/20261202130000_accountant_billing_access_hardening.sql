-- Accountant / Billing role hardening:
-- 1. Allow `billing` members to resolve active org AI provider metadata via list_ai_integrations
--    so they can use the private AI Assistant (secrets stay in Vault; management APIs stay owner-only).
-- 2. Restrict `billing` visibility on `timeline_events` strictly to financial entities (`invoice`, `bill`).
-- 3. Allow `billing` read-only access to uploaded `bill` and `invoice` document attachments
--    (e.g. vendor bill PDFs / receipts) without exposing CRM/sales/project documents.

set search_path = public, extensions, pg_catalog;

-- ---------------------------------------------------------------------------
-- 1. AI integrations lookup for Assistant (include `billing`)
-- ---------------------------------------------------------------------------

create or replace function public.list_ai_integrations(p_org_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  rows jsonb;
begin
  if actor_id is null then
    raise exception 'Authentication is required'
      using errcode = '42501';
  end if;

  if not private.has_org_role(
    p_org_id,
    array['owner', 'admin', 'member', 'readonly', 'billing']
  ) then
    raise exception 'Forbidden'
      using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', i.id,
      'org_id', i.org_id,
      'type', i.type,
      'provider', case i.type
        when 'ai_openai' then 'openai'
        when 'ai_anthropic' then 'anthropic'
        when 'ai_google' then 'google'
        when 'ai_openrouter' then 'openrouter'
        else null
      end,
      'name', i.name,
      'status', i.status,
      'config', i.config,
      'selected_model', nullif(trim(i.config ->> 'model'), ''),
      'credentials_configured', (i.secret_ref is not null),
      'credentials_updated_at', i.credentials_updated_at,
      'connected_by', i.connected_by,
      'last_error_code', i.last_error_code,
      'version', i.version,
      'created_at', i.created_at,
      'updated_at', i.updated_at
    )
  order by i.type
  ), '[]'::jsonb)
  into rows
  from public.integrations i
  where i.org_id = p_org_id
    and i.deleted_at is null
    and i.type like 'ai_%';

  return rows;
end;
$$;

revoke all on function public.list_ai_integrations(uuid) from public, anon;
grant execute on function public.list_ai_integrations(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Tighten timeline_events SELECT RLS for `billing` to invoice & bill only
-- ---------------------------------------------------------------------------

drop policy if exists timeline_events_select_member on public.timeline_events;

create policy timeline_events_select_member
on public.timeline_events
for select
to authenticated
using (
  private.has_org_role(
    org_id,
    array['owner', 'admin', 'member', 'readonly']
  )
  or (
    entity_type in ('invoice', 'bill')
    and (source_type is null or source_type in ('invoice', 'bill', 'payment', 'recurring_invoice'))
    and kind <> 'conversion'
    and private.has_org_role(org_id, array['billing'])
  )
);

-- ---------------------------------------------------------------------------
-- 3. Read-only bill & invoice document attachments for `billing`
-- ---------------------------------------------------------------------------

-- SECURITY DEFINER helper avoids RLS recursion between documents and document_links.
create or replace function private.document_is_financial_attachment(
  p_org_id uuid,
  p_document_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.document_links dl
    where dl.org_id = p_org_id
      and dl.document_id = p_document_id
      and dl.deleted_at is null
      and dl.entity_type in ('bill', 'invoice')
  );
$$;

revoke all on function private.document_is_financial_attachment(uuid, uuid)
  from public, anon, authenticated;

drop policy if exists documents_select_member on public.documents;

create policy documents_select_member
on public.documents
for select
to authenticated
using (
  deleted_at is null
  and (
    private.has_org_role(
      org_id,
      array['owner', 'admin', 'member', 'readonly']
    )
    or (
      private.has_org_role(org_id, array['billing'])
      and private.document_is_financial_attachment(org_id, id)
    )
  )
);

drop policy if exists document_links_select_member on public.document_links;

create policy document_links_select_member
on public.document_links
for select
to authenticated
using (
  deleted_at is null
  and (
    private.has_org_role(
      org_id,
      array['owner', 'admin', 'member', 'readonly']
    )
    or (
      entity_type in ('bill', 'invoice')
      and private.has_org_role(org_id, array['billing'])
    )
  )
  and exists (
    select 1
    from public.documents
    where documents.id = document_links.document_id
      and documents.org_id = document_links.org_id
      and documents.deleted_at is null
  )
);

create or replace function public.browse_entity_documents(
  p_org_id uuid,
  p_entity_type text,
  p_entity_id uuid,
  p_folder_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  folders_json jsonb;
  documents_json jsonb;
begin
  if actor_id is null then
    raise exception 'Authentication is required'
      using errcode = '42501';
  end if;

  if not private.has_org_role(
    p_org_id,
    array['owner', 'admin', 'member', 'readonly']
  ) then
    if not (
      p_entity_type in ('bill', 'invoice')
      and private.has_org_role(p_org_id, array['billing'])
    ) then
      raise exception 'This action is not permitted'
        using errcode = '42501';
    end if;
  end if;

  perform private.assert_document_entity_type(p_entity_type);

  if p_entity_id is null then
    raise exception 'Document entity_id is required'
      using errcode = '22023';
  end if;

  if p_folder_id is not null then
    perform private.assert_document_folder_placement(
      p_org_id,
      p_entity_type,
      p_entity_id,
      p_folder_id
    );
  end if;

  select coalesce(
    jsonb_agg(to_jsonb(document_folders) order by document_folders.name, document_folders.id),
    '[]'::jsonb
  )
  into folders_json
  from public.document_folders
  where document_folders.org_id = p_org_id
    and document_folders.entity_type = p_entity_type
    and document_folders.entity_id = p_entity_id
    and document_folders.deleted_at is null
    and document_folders.parent_id is not distinct from p_folder_id;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'document', to_jsonb(documents),
        'link', to_jsonb(document_links)
      )
      order by documents.name, documents.id
    ),
    '[]'::jsonb
  )
  into documents_json
  from public.document_links
  join public.documents
    on documents.id = document_links.document_id
   and documents.org_id = document_links.org_id
  where document_links.org_id = p_org_id
    and document_links.entity_type = p_entity_type
    and document_links.entity_id = p_entity_id
    and document_links.deleted_at is null
    and document_links.folder_id is not distinct from p_folder_id
    and documents.deleted_at is null
    and documents.status in ('ready', 'pending_upload');

  return jsonb_build_object(
    'folders', folders_json,
    'documents', documents_json
  );
end;
$$;

revoke all on function public.browse_entity_documents(uuid, text, uuid, uuid)
  from public, anon;
grant execute on function public.browse_entity_documents(uuid, text, uuid, uuid)
  to authenticated;
