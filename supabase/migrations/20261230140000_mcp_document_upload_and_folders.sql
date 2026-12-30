-- MCP document upload & folder path management:
-- 1. Add text/markdown to org-documents bucket allowed_mime_types.
-- 2. Enable service_role (org API key / autonomous assistant) with optional p_actor_id
--    on document folder & upload lifecycle RPCs.
-- 3. Add optional p_notes to create_document_upload_intent so MCP-uploaded documents
--    are immediately searchable via list_documents / search_crm.
-- 4. Add idempotent public.ensure_document_folder_path RPC for nested folder resolution
--    and on-demand creation.

set search_path = public, extensions, pg_catalog;

-- ---------------------------------------------------------------------------
-- 1. Allow text/markdown in org-documents bucket
-- ---------------------------------------------------------------------------

update storage.buckets
set allowed_mime_types = array[
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/heic',
  'image/heif',
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/vtt',
  'application/rtf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation',
  'message/rfc822',
  'application/vnd.ms-outlook'
]
where id = 'org-documents';

-- ---------------------------------------------------------------------------
-- 2. Shared actor authorization helper for document mutations
-- ---------------------------------------------------------------------------

create or replace function private.resolve_document_write_actor(
  p_org_id uuid,
  p_actor_id uuid default null
)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  jwt_uid uuid := auth.uid();
begin
  if jwt_uid is not null then
    if not private.has_org_role(p_org_id, array['owner', 'admin', 'member']) then
      raise exception 'This action is not permitted'
        using errcode = '42501';
    end if;
    return jwt_uid;
  end if;

  if auth.role() = 'service_role' then
    if p_actor_id is not null then
      if not exists (
        select 1
        from public.memberships m
        join public.organisations o on o.id = m.org_id
        where m.org_id = p_org_id
          and m.user_id = p_actor_id
          and m.status = 'active'
          and o.deleted_at is null
          and m.role = any (array['owner', 'admin', 'member'])
      ) then
        raise exception 'This action is not permitted'
          using errcode = '42501';
      end if;
      return p_actor_id;
    end if;

    -- Org API-key actor with no live user creator; Edge has already verified
    -- key scope and membership role. Still confirm the organisation exists.
    if not exists (
      select 1
      from public.organisations o
      where o.id = p_org_id
        and o.deleted_at is null
    ) then
      raise exception 'Organisation not found'
        using errcode = 'P0002';
    end if;
    return null;
  end if;

  raise exception 'Authentication is required'
    using errcode = '42501';
end;
$$;

revoke all on function private.resolve_document_write_actor(uuid, uuid)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Folder RPCs (drop old signatures to avoid default-arg overload ambiguity)
-- ---------------------------------------------------------------------------

drop function if exists public.create_document_folder(uuid, text, uuid, text, uuid);

create or replace function public.create_document_folder(
  p_org_id uuid,
  p_entity_type text,
  p_entity_id uuid,
  p_name text,
  p_parent_id uuid default null,
  p_actor_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid;
  folder_name text;
  folder_row public.document_folders;
begin
  actor_id := private.resolve_document_write_actor(p_org_id, p_actor_id);

  perform private.assert_document_entity_exists(p_org_id, p_entity_type, p_entity_id);
  perform private.assert_document_folder_placement(
    p_org_id,
    p_entity_type,
    p_entity_id,
    p_parent_id
  );

  folder_name := nullif(trim(coalesce(p_name, '')), '');
  if folder_name is null or char_length(folder_name) > 160 then
    raise exception 'Folder name must be between 1 and 160 characters'
      using errcode = '22023';
  end if;

  begin
    insert into public.document_folders (
      org_id,
      entity_type,
      entity_id,
      parent_id,
      name,
      created_by,
      updated_by
    )
    values (
      p_org_id,
      p_entity_type,
      p_entity_id,
      p_parent_id,
      folder_name,
      actor_id,
      actor_id
    )
    returning * into folder_row;
  exception
    when unique_violation then
      raise exception 'A folder with this name already exists under the same parent'
        using errcode = '23505';
  end;

  return jsonb_build_object('folder', to_jsonb(folder_row));
end;
$$;

revoke all on function public.create_document_folder(uuid, text, uuid, text, uuid, uuid)
  from public, anon;
grant execute on function public.create_document_folder(uuid, text, uuid, text, uuid, uuid)
  to authenticated, service_role;

-- Idempotent nested folder path resolver & creator.
create or replace function public.ensure_document_folder_path(
  p_org_id uuid,
  p_entity_type text,
  p_entity_id uuid,
  p_segments text[],
  p_parent_id uuid default null,
  p_create_missing boolean default true,
  p_actor_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid;
  seg_count integer;
  raw_seg text;
  seg_name text;
  current_parent_id uuid := p_parent_id;
  folder_row public.document_folders;
  created_ids uuid[] := array[]::uuid[];
  resolved_folders jsonb := '[]'::jsonb;
  resolved_names text[] := array[]::text[];
begin
  actor_id := private.resolve_document_write_actor(p_org_id, p_actor_id);

  perform private.assert_document_entity_exists(p_org_id, p_entity_type, p_entity_id);
  if p_parent_id is not null then
    perform private.assert_document_folder_placement(
      p_org_id,
      p_entity_type,
      p_entity_id,
      p_parent_id
    );
  end if;

  seg_count := coalesce(array_length(p_segments, 1), 0);
  if seg_count < 1 or seg_count > 10 then
    raise exception 'Folder path must contain between 1 and 10 segments'
      using errcode = '22023';
  end if;

  foreach raw_seg in array p_segments loop
    seg_name := nullif(trim(coalesce(raw_seg, '')), '');
    if seg_name is null
      or char_length(seg_name) > 160
      or seg_name in ('.', '..')
      or seg_name like '%/%'
      or seg_name like '%\%'
    then
      raise exception 'Invalid folder path segment'
        using errcode = '22023';
    end if;

    -- Prefer exact sibling name match, falling back to case-insensitive match
    -- to avoid duplicate "Contracts" vs "contracts" siblings.
    select * into folder_row
    from public.document_folders f
    where f.org_id = p_org_id
      and f.entity_type = p_entity_type
      and f.entity_id = p_entity_id
      and f.deleted_at is null
      and f.parent_id is not distinct from current_parent_id
      and lower(f.name) = lower(seg_name)
    order by (f.name = seg_name) desc, f.created_at asc, f.id asc
    limit 1;

    if not found then
      if not coalesce(p_create_missing, true) then
        raise exception 'Document folder not found: %', seg_name
          using errcode = 'P0002';
      end if;

      begin
        insert into public.document_folders (
          org_id,
          entity_type,
          entity_id,
          parent_id,
          name,
          created_by,
          updated_by
        )
        values (
          p_org_id,
          p_entity_type,
          p_entity_id,
          current_parent_id,
          seg_name,
          actor_id,
          actor_id
        )
        returning * into folder_row;

        created_ids := array_append(created_ids, folder_row.id);
      exception
        when unique_violation then
          select * into folder_row
          from public.document_folders f
          where f.org_id = p_org_id
            and f.entity_type = p_entity_type
            and f.entity_id = p_entity_id
            and f.deleted_at is null
            and f.parent_id is not distinct from current_parent_id
            and lower(f.name) = lower(seg_name)
          order by (f.name = seg_name) desc, f.created_at asc, f.id asc
          limit 1;

          if not found then
            raise;
          end if;
      end;
    end if;

    current_parent_id := folder_row.id;
    resolved_folders := resolved_folders || jsonb_build_array(to_jsonb(folder_row));
    resolved_names := array_append(resolved_names, folder_row.name);
  end loop;

  return jsonb_build_object(
    'folder', to_jsonb(folder_row),
    'path', array_to_string(resolved_names, '/'),
    'created_folder_ids', to_jsonb(created_ids),
    'folders', resolved_folders
  );
end;
$$;

revoke all on function public.ensure_document_folder_path(
  uuid, text, uuid, text[], uuid, boolean, uuid
) from public, anon;
grant execute on function public.ensure_document_folder_path(
  uuid, text, uuid, text[], uuid, boolean, uuid
) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Upload lifecycle & move RPCs with service_role + p_actor_id support
-- ---------------------------------------------------------------------------

drop function if exists public.create_document_upload_intent(
  uuid, text, uuid, uuid, text, text, text, bigint, text
);

create or replace function public.create_document_upload_intent(
  p_org_id uuid,
  p_entity_type text,
  p_entity_id uuid,
  p_folder_id uuid,
  p_name text,
  p_category text,
  p_mime_type text,
  p_size_bytes bigint,
  p_sha256 text,
  p_notes text default null,
  p_actor_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid;
  doc_id uuid := gen_random_uuid();
  object_id uuid := gen_random_uuid();
  doc_name text;
  doc_notes text;
  mime text;
  digest text;
  storage_key text;
  doc_row public.documents;
  link_row public.document_links;
begin
  actor_id := private.resolve_document_write_actor(p_org_id, p_actor_id);

  perform private.assert_document_entity_exists(p_org_id, p_entity_type, p_entity_id);
  perform private.assert_document_folder_placement(
    p_org_id,
    p_entity_type,
    p_entity_id,
    p_folder_id
  );

  doc_name := nullif(trim(coalesce(p_name, '')), '');
  if doc_name is null or char_length(doc_name) > 160 then
    raise exception 'Document name must be between 1 and 160 characters'
      using errcode = '22023';
  end if;

  doc_notes := nullif(trim(coalesce(p_notes, '')), '');
  if doc_notes is not null and char_length(doc_notes) > 2000 then
    raise exception 'Document notes must not exceed 2000 characters'
      using errcode = '22023';
  end if;

  if p_category is null
    or p_category not in (
      'contract',
      'proposal',
      'invoice',
      'receipt',
      'transcript',
      'recording',
      'other'
    )
  then
    raise exception 'Document category is invalid'
      using errcode = '22023';
  end if;

  mime := nullif(trim(coalesce(p_mime_type, '')), '');
  if mime is null or char_length(mime) > 255 then
    raise exception 'Document mime_type is invalid'
      using errcode = '22023';
  end if;

  if p_size_bytes is null or p_size_bytes < 0 then
    raise exception 'Document size_bytes must be a non-negative integer'
      using errcode = '22023';
  end if;

  if p_size_bytes > 52428800 then
    raise exception 'Document exceeds the maximum upload size'
      using errcode = '22023';
  end if;

  digest := lower(nullif(trim(coalesce(p_sha256, '')), ''));
  if digest is null or digest !~ '^[a-f0-9]{64}$' then
    raise exception 'Document sha256 must be a 64-character hex digest'
      using errcode = '22023';
  end if;

  -- Server-owned object key; clients must not supply storage_path.
  storage_key :=
    'org/'
    || p_org_id::text
    || '/documents/'
    || doc_id::text
    || '/'
    || object_id::text;

  insert into public.documents (
    id,
    org_id,
    name,
    category,
    notes,
    bucket,
    storage_path,
    mime_type,
    size_bytes,
    sha256,
    uploaded_by,
    scan_status,
    metadata,
    status,
    upload_expires_at,
    created_by,
    updated_by
  )
  values (
    doc_id,
    p_org_id,
    doc_name,
    p_category,
    doc_notes,
    'org-documents',
    storage_key,
    mime,
    p_size_bytes,
    digest,
    actor_id,
    'pending',
    '{}'::jsonb,
    'pending_upload',
    now() + interval '1 hour',
    actor_id,
    actor_id
  )
  returning * into doc_row;

  insert into public.document_links (
    org_id,
    document_id,
    entity_type,
    entity_id,
    folder_id,
    created_by,
    updated_by
  )
  values (
    p_org_id,
    doc_row.id,
    p_entity_type,
    p_entity_id,
    p_folder_id,
    actor_id,
    actor_id
  )
  returning * into link_row;

  return jsonb_build_object(
    'document', to_jsonb(doc_row),
    'link', to_jsonb(link_row)
  );
end;
$$;

revoke all on function public.create_document_upload_intent(
  uuid, text, uuid, uuid, text, text, text, bigint, text, text, uuid
) from public, anon;
grant execute on function public.create_document_upload_intent(
  uuid, text, uuid, uuid, text, text, text, bigint, text, text, uuid
) to authenticated, service_role;

drop function if exists public.finalize_document_upload(uuid, uuid, bigint, text);

create or replace function public.finalize_document_upload(
  p_org_id uuid,
  p_document_id uuid,
  p_expected_size_bytes bigint default null,
  p_expected_sha256 text default null,
  p_actor_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid;
  doc_row public.documents;
  object_row storage.objects;
  object_size bigint;
  object_mime text;
  object_etag text;
  expected_digest text;
begin
  actor_id := private.resolve_document_write_actor(p_org_id, p_actor_id);

  select * into doc_row
  from public.documents
  where documents.id = p_document_id
    and documents.org_id = p_org_id
    and documents.deleted_at is null
  for update;

  if not found then
    raise exception 'Document not found'
      using errcode = 'P0002';
  end if;

  if doc_row.status = 'ready' then
    return jsonb_build_object('document', to_jsonb(doc_row));
  end if;

  if doc_row.status not in ('pending_upload', 'orphan', 'failed') then
    raise exception 'Document cannot be finalized from status %', doc_row.status
      using errcode = '22023';
  end if;

  if doc_row.status = 'pending_upload' then
    doc_row := private.mark_expired_pending_document(doc_row.id, p_org_id);
    if doc_row is null then
      raise exception 'Document not found'
        using errcode = 'P0002';
    end if;

    if doc_row.status = 'orphan' then
      return jsonb_build_object('document', to_jsonb(doc_row));
    end if;
  end if;

  select * into object_row
  from storage.objects
  where objects.bucket_id = doc_row.bucket
    and objects.name = doc_row.storage_path;

  if not found then
    update public.documents
    set
      status = case
        when doc_row.upload_expires_at is not null
          and doc_row.upload_expires_at <= now()
        then 'orphan'
        else 'failed'
      end,
      updated_by = coalesce(actor_id, documents.updated_by)
    where documents.id = doc_row.id
    returning * into doc_row;

    return jsonb_build_object('document', to_jsonb(doc_row));
  end if;

  object_size := coalesce(
    nullif(object_row.metadata ->> 'size', '')::bigint,
    nullif(object_row.metadata ->> 'contentLength', '')::bigint
  );
  object_mime := nullif(trim(coalesce(object_row.metadata ->> 'mimetype', '')), '');
  object_etag := coalesce(
    nullif(trim(coalesce(object_row.metadata ->> 'eTag', '')), ''),
    nullif(trim(coalesce(object_row.version, '')), '')
  );

  expected_digest := lower(nullif(trim(coalesce(p_expected_sha256, '')), ''));
  if expected_digest is not null and expected_digest !~ '^[a-f0-9]{64}$' then
    raise exception 'Document sha256 must be a 64-character hex digest'
      using errcode = '22023';
  end if;

  if p_expected_size_bytes is not null
    and p_expected_size_bytes is distinct from doc_row.size_bytes
  then
    update public.documents
    set
      status = 'failed',
      updated_by = coalesce(actor_id, documents.updated_by)
    where documents.id = doc_row.id
    returning * into doc_row;

    return jsonb_build_object('document', to_jsonb(doc_row));
  end if;

  if object_size is not null and object_size is distinct from doc_row.size_bytes then
    update public.documents
    set
      status = 'failed',
      updated_by = coalesce(actor_id, documents.updated_by)
    where documents.id = doc_row.id
    returning * into doc_row;

    return jsonb_build_object('document', to_jsonb(doc_row));
  end if;

  if expected_digest is not null and expected_digest is distinct from doc_row.sha256 then
    update public.documents
    set
      status = 'failed',
      updated_by = coalesce(actor_id, documents.updated_by)
    where documents.id = doc_row.id
    returning * into doc_row;

    return jsonb_build_object('document', to_jsonb(doc_row));
  end if;

  update public.documents
  set
    status = 'ready',
    uploaded_at = coalesce(object_row.created_at, now()),
    uploaded_by = coalesce(documents.uploaded_by, actor_id),
    storage_version = object_etag,
    mime_type = coalesce(object_mime, documents.mime_type),
    size_bytes = coalesce(object_size, documents.size_bytes),
    upload_expires_at = null,
    updated_by = coalesce(actor_id, documents.updated_by)
  where documents.id = doc_row.id
  returning * into doc_row;

  return jsonb_build_object('document', to_jsonb(doc_row));
end;
$$;

revoke all on function public.finalize_document_upload(uuid, uuid, bigint, text, uuid)
  from public, anon;
grant execute on function public.finalize_document_upload(uuid, uuid, bigint, text, uuid)
  to authenticated, service_role;

drop function if exists public.move_document_link(uuid, uuid, text, uuid, integer, uuid);

create or replace function public.move_document_link(
  p_org_id uuid,
  p_document_id uuid,
  p_entity_type text,
  p_entity_id uuid,
  p_expected_version integer,
  p_folder_id uuid default null,
  p_actor_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid;
  link_row public.document_links;
  doc_row public.documents;
begin
  actor_id := private.resolve_document_write_actor(p_org_id, p_actor_id);

  perform private.assert_document_entity_type(p_entity_type);

  select * into doc_row
  from public.documents
  where documents.id = p_document_id
    and documents.org_id = p_org_id
    and documents.deleted_at is null
  for share;

  if not found then
    raise exception 'Document not found'
      using errcode = 'P0002';
  end if;

  select * into link_row
  from public.document_links
  where document_links.org_id = p_org_id
    and document_links.document_id = p_document_id
    and document_links.entity_type = p_entity_type
    and document_links.entity_id = p_entity_id
    and document_links.deleted_at is null
  for update;

  if not found then
    raise exception 'Document link not found'
      using errcode = 'P0002';
  end if;

  if link_row.version is distinct from p_expected_version then
    raise exception 'Document link version conflict'
      using errcode = 'P0001';
  end if;

  perform private.assert_document_folder_placement(
    p_org_id,
    p_entity_type,
    p_entity_id,
    p_folder_id
  );

  update public.document_links
  set
    folder_id = p_folder_id,
    updated_by = coalesce(actor_id, document_links.updated_by)
  where document_links.id = link_row.id
  returning * into link_row;

  return jsonb_build_object('link', to_jsonb(link_row));
end;
$$;

revoke all on function public.move_document_link(uuid, uuid, text, uuid, integer, uuid, uuid)
  from public, anon;
grant execute on function public.move_document_link(uuid, uuid, text, uuid, integer, uuid, uuid)
  to authenticated, service_role;
