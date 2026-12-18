-- Fix document preview/download 42501 lookup failure and enable API-key/MCP document browsing:
-- 1. `documents_select_member` RLS policy invokes `private.document_is_financial_attachment(org_id, id)`
--    as role `authenticated`. Migration 20261202130000 accidentally revoked EXECUTE from
--    `authenticated`, causing direct SELECTs on `public.documents` (including GET /documents/:id/download
--    used by Preview Document and Download) to fail with 42501 permission denied.
-- 2. Allow `public.browse_entity_documents` to run under `service_role` (API-key MCP callers,
--    where Edge has already verified org scope and membership role), matching other MCP RPCs.

set search_path = public, extensions, pg_catalog;

-- 1. Grant EXECUTE on RLS helper to authenticated & service_role (keep public/anon revoked)
revoke all on function private.document_is_financial_attachment(uuid, uuid)
  from public, anon;
grant execute on function private.document_is_financial_attachment(uuid, uuid)
  to authenticated, service_role;

-- 2. Allow service_role (API-key MCP) to call browse_entity_documents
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
  if auth.role() = 'service_role' then
    -- Edge API-key layer has already verified organisation scope and membership role.
    null;
  else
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
  to authenticated, service_role;
