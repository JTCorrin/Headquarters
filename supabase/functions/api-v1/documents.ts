import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '../_shared/database.ts'
import {
  extractDocumentText,
  MAX_DOCUMENT_EXTRACT_BYTES,
  sliceExtractedText,
} from './document-text.ts'
import { ApiError, etag, jsonBody, jsonResponse, parseUuid, parseVersion } from './http.ts'

const ENTITY_TYPES = new Set([
  'client',
  'contact',
  'lead',
  'organisation',
  'meeting',
  'bill',
])

const CATEGORIES = new Set([
  'contract',
  'proposal',
  'invoice',
  'receipt',
  'transcript',
  'recording',
  'other',
])

const MAX_UPLOAD_BYTES = 52_428_800
const SIGNED_UPLOAD_SECONDS = 3600
const SIGNED_DOWNLOAD_SECONDS = 300

// Must match src/lib/crm/document-mime.ts and the `org-documents` bucket
// allowed_mime_types (migration 20261001100000_open_source_hardening.sql).
export const ALLOWED_DOCUMENT_MIME_TYPES: ReadonlySet<string> = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/heic',
  'image/heif',
  'text/plain',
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
  'application/vnd.ms-outlook',
])

// Signed URLs are served from the storage origin; only these render inline.
const INLINE_DOCUMENT_MIME_TYPES: ReadonlySet<string> = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
])

function normalizeMimeType(value: string): string {
  return value.toLowerCase().split(';')[0]?.trim() ?? ''
}

type DatabaseClient = SupabaseClient<Database>
type MembershipRole = Database['public']['Tables']['memberships']['Row']['role']

interface DatabaseError {
  code?: string
  message?: string
}

function databaseError(error: DatabaseError, requestId: string): ApiError {
  if (error.message?.toLowerCase().includes('version conflict')) {
    return new ApiError(412, 'PRECONDITION_FAILED', error.message)
  }
  if (error.code === '42501') {
    return new ApiError(403, 'FORBIDDEN', error.message ?? 'This action is not permitted')
  }
  if (error.code === 'P0002' || error.code === 'no_data_found') {
    return new ApiError(404, 'NOT_FOUND', error.message ?? 'Resource not found')
  }
  if (error.code === '23505') {
    // Postgres-generated unique-violation messages leak constraint names; keep generic.
    return new ApiError(409, 'CONFLICT', 'Resource conflict')
  }
  if (error.code === '22023') {
    // Deliberate RAISE from our own RPCs; the message is user-facing.
    return new ApiError(422, 'VALIDATION_ERROR', error.message ?? 'Validation failed')
  }
  if (error.code === '23514' || error.code === '23503' || error.code === '22003') {
    // Postgres-generated constraint messages leak schema details; keep generic.
    return new ApiError(422, 'VALIDATION_ERROR', 'Validation failed')
  }
  console.error('Document RPC failed', { request_id: requestId, code: error.code })
  return new ApiError(500, 'INTERNAL_ERROR', 'Document operation failed')
}

const BILLING_DOCUMENT_ENTITY_TYPES = new Set(['bill', 'invoice'])

function assertCanReadDocuments(role: MembershipRole, entityType?: string): void {
  if (role === 'billing') {
    if (entityType && !BILLING_DOCUMENT_ENTITY_TYPES.has(entityType)) {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'Accountant / Billing members can only access bill and invoice documents',
      )
    }
    return
  }
}

function assertCanMutateDocuments(role: MembershipRole): void {
  if (role === 'billing') {
    throw new ApiError(403, 'FORBIDDEN', 'Accountant / Billing members cannot modify documents')
  }
  if (role === 'readonly') {
    throw new ApiError(403, 'FORBIDDEN', 'Readonly members cannot modify documents')
  }
}

export function parseDocumentEntityType(value: string): string {
  if (!ENTITY_TYPES.has(value)) {
    throw new ApiError(400, 'BAD_REQUEST', 'entity_type is invalid', {
      entity_type: 'Must be a supported entity type',
    })
  }
  return value
}

function isSha256(value: string): boolean {
  return /^[a-f0-9]{64}$/.test(value)
}

/** Prefer `STORAGE_PUBLIC_URL`, else `PUBLIC_SUPABASE_URL`; trim trailing slash. */
export function resolveStoragePublicBase(
  getEnv: (key: string) => string | undefined = (key) => Deno.env.get(key),
): string | null {
  const raw = getEnv('STORAGE_PUBLIC_URL') ?? getEnv('PUBLIC_SUPABASE_URL')
  const base = raw?.trim().replace(/\/+$/, '')
  return base || null
}

/**
 * Edge `SUPABASE_URL` is often an internal Docker host (`http://kong:8000`).
 * Browsers need the LAN/public Kong origin from `STORAGE_PUBLIC_URL` or `PUBLIC_SUPABASE_URL`.
 * When unset, return the signed URL unchanged (local CI / single-host).
 */
export function rewriteStorageSignedUrl(
  signedUrl: string,
  publicBaseUrl: string | null | undefined = undefined,
): string {
  const base = publicBaseUrl !== undefined
    ? (publicBaseUrl?.trim().replace(/\/+$/, '') || null)
    : resolveStoragePublicBase()
  if (!base) return signedUrl

  let signed: URL
  let publicBase: URL
  try {
    signed = new URL(signedUrl)
    publicBase = new URL(base)
  } catch {
    return signedUrl
  }

  signed.protocol = publicBase.protocol
  signed.hostname = publicBase.hostname
  signed.port = publicBase.port
  return signed.toString()
}

function serviceRoleClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !key) {
    throw new ApiError(
      500,
      'INTERNAL_ERROR',
      'Storage service credentials are unavailable',
    )
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

export function validateUploadIntentBody(
  body: Record<string, unknown>,
): {
  name: string
  category: string
  mime_type: string
  size_bytes: number
  sha256: string
  folder_id: string | null
} {
  const fields: Record<string, string> = {}
  const writable = new Set([
    'name',
    'category',
    'mime_type',
    'size_bytes',
    'sha256',
    'folder_id',
  ])
  for (const key of Object.keys(body)) {
    if (!writable.has(key)) fields[key] = 'Field is not writable'
  }

  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 160) fields.name = 'Must be 1–160 characters'

  const category = typeof body.category === 'string' ? body.category : ''
  if (!CATEGORIES.has(category)) fields.category = 'Must be a valid category'

  const mimeType = typeof body.mime_type === 'string' ? normalizeMimeType(body.mime_type) : ''
  if (!ALLOWED_DOCUMENT_MIME_TYPES.has(mimeType)) {
    fields.mime_type = 'Unsupported file type'
  }

  const sizeBytes = body.size_bytes
  if (
    typeof sizeBytes !== 'number' ||
    !Number.isInteger(sizeBytes) ||
    sizeBytes < 0 ||
    sizeBytes > MAX_UPLOAD_BYTES
  ) {
    fields.size_bytes = `Must be an integer between 0 and ${MAX_UPLOAD_BYTES}`
  }

  const sha256 = typeof body.sha256 === 'string' ? body.sha256.trim().toLowerCase() : ''
  if (!isSha256(sha256)) fields.sha256 = 'Must be a 64-character hex digest'

  let folderId: string | null = null
  if ('folder_id' in body && body.folder_id !== null) {
    if (typeof body.folder_id !== 'string') {
      fields.folder_id = 'Must be a UUID or null'
    } else {
      try {
        folderId = parseUuid(body.folder_id, 'folder_id')
      } catch {
        fields.folder_id = 'Must be a UUID or null'
      }
    }
  }

  if (Object.keys(fields).length > 0) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Upload intent validation failed', fields)
  }

  return {
    name,
    category,
    mime_type: mimeType,
    size_bytes: sizeBytes as number,
    sha256,
    folder_id: folderId,
  }
}

export function validateFolderCreateBody(
  body: Record<string, unknown>,
): { name: string; parent_id: string | null } {
  const fields: Record<string, string> = {}
  for (const key of Object.keys(body)) {
    if (key !== 'name' && key !== 'parent_id') fields[key] = 'Field is not writable'
  }
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 160) fields.name = 'Must be 1–160 characters'

  let parentId: string | null = null
  if ('parent_id' in body && body.parent_id !== null) {
    if (typeof body.parent_id !== 'string') {
      fields.parent_id = 'Must be a UUID or null'
    } else {
      try {
        parentId = parseUuid(body.parent_id, 'parent_id')
      } catch {
        fields.parent_id = 'Must be a UUID or null'
      }
    }
  }

  if (Object.keys(fields).length > 0) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Folder validation failed', fields)
  }
  return { name, parent_id: parentId }
}

async function browseEntityDocuments(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  entityType: string,
  entityId: string,
  requestId: string,
): Promise<Response> {
  const url = new URL(req.url)
  const folderParam = url.searchParams.get('folder_id')
  const folderId = folderParam ? parseUuid(folderParam, 'folder_id') : null

  const { data, error } = await db.rpc('browse_entity_documents', {
    p_org_id: orgId,
    p_entity_type: entityType,
    p_entity_id: entityId,
    p_folder_id: folderId,
  })
  if (error) throw databaseError(error, requestId)
  return jsonResponse({ data }, 200, requestId)
}

async function createFolder(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  entityType: string,
  entityId: string,
  requestId: string,
): Promise<Response> {
  const body = validateFolderCreateBody(await jsonBody(req))
  const { data, error } = await db.rpc('create_document_folder', {
    p_org_id: orgId,
    p_entity_type: entityType,
    p_entity_id: entityId,
    p_name: body.name,
    p_parent_id: body.parent_id,
  })
  if (error) throw databaseError(error, requestId)
  const folder = (data as { folder: { id: string; version: number } }).folder
  return jsonResponse({ data }, 201, requestId, {
    etag: etag(folder.version),
    location: `/api/v1/document-folders/${folder.id}`,
  })
}

async function createUploadIntent(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  entityType: string,
  entityId: string,
  requestId: string,
): Promise<Response> {
  const body = validateUploadIntentBody(await jsonBody(req))
  const { data, error } = await db.rpc('create_document_upload_intent', {
    p_org_id: orgId,
    p_entity_type: entityType,
    p_entity_id: entityId,
    p_folder_id: body.folder_id,
    p_name: body.name,
    p_category: body.category,
    p_mime_type: body.mime_type,
    p_size_bytes: body.size_bytes,
    p_sha256: body.sha256,
  })
  if (error) throw databaseError(error, requestId)

  const payload = data as {
    document: { id: string; bucket: string; storage_path: string; version: number }
    link: unknown
  }

  const admin = serviceRoleClient()
  const { data: signed, error: signError } = await admin.storage
    .from(payload.document.bucket)
    .createSignedUploadUrl(payload.document.storage_path)

  if (signError || !signed) {
    console.error('Signed upload URL failed', {
      request_id: requestId,
      message: signError?.message,
    })
    throw new ApiError(500, 'INTERNAL_ERROR', 'Could not create signed upload URL')
  }

  return jsonResponse(
    {
      data: {
        ...payload,
        upload: {
          signed_url: rewriteStorageSignedUrl(signed.signedUrl),
          token: signed.token,
          path: signed.path,
          expires_in: SIGNED_UPLOAD_SECONDS,
        },
      },
    },
    201,
    requestId,
    {
      etag: etag(payload.document.version),
      location: `/api/v1/documents/${payload.document.id}`,
    },
  )
}

async function finalizeUpload(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  documentId: string,
  requestId: string,
): Promise<Response> {
  const body = (await jsonBody(req).catch(() => ({}))) as Record<string, unknown>
  let expectedSize: number | null = null
  let expectedSha: string | null = null
  if ('expected_size_bytes' in body && body.expected_size_bytes !== null) {
    if (
      typeof body.expected_size_bytes !== 'number' ||
      !Number.isInteger(body.expected_size_bytes)
    ) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'expected_size_bytes is invalid', {
        expected_size_bytes: 'Must be an integer',
      })
    }
    expectedSize = body.expected_size_bytes
  }
  if ('expected_sha256' in body && body.expected_sha256 !== null) {
    if (typeof body.expected_sha256 !== 'string' || !isSha256(body.expected_sha256)) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'expected_sha256 is invalid', {
        expected_sha256: 'Must be a 64-character hex digest',
      })
    }
    expectedSha = body.expected_sha256.toLowerCase()
  }

  const { data, error } = await db.rpc('finalize_document_upload', {
    p_org_id: orgId,
    p_document_id: documentId,
    p_expected_size_bytes: expectedSize,
    p_expected_sha256: expectedSha,
  })
  if (error) throw databaseError(error, requestId)
  const document = (data as { document: { version: number } }).document
  return jsonResponse({ data }, 200, requestId, { etag: etag(document.version) })
}

function wantsInlineDocumentDownload(req: Request): boolean {
  const value = new URL(req.url).searchParams.get('inline')?.toLowerCase()
  return value === '1' || value === 'true'
}

async function loadDocumentLinks(
  db: DatabaseClient,
  orgId: string,
  documentIds: string[],
): Promise<
  Map<
    string,
    Array<{
      entity_type: string
      entity_id: string
      folder_id: string | null
      folder_name: string | null
    }>
  >
> {
  const result = new Map<
    string,
    Array<{
      entity_type: string
      entity_id: string
      folder_id: string | null
      folder_name: string | null
    }>
  >()
  if (documentIds.length === 0) return result

  const { data: links } = await db
    .from('document_links')
    .select('document_id,entity_type,entity_id,folder_id')
    .eq('org_id', orgId)
    .in('document_id', documentIds)
    .is('deleted_at', null)

  if (!links?.length) return result

  const folderIds = Array.from(
    new Set(
      links
        .map((l) => l.folder_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  )
  const folderNames = new Map<string, string>()
  if (folderIds.length > 0) {
    const { data: folders } = await db
      .from('document_folders')
      .select('id,name')
      .eq('org_id', orgId)
      .in('id', folderIds)
      .is('deleted_at', null)
    for (const f of folders ?? []) {
      folderNames.set(f.id, f.name)
    }
  }

  for (const link of links) {
    const list = result.get(link.document_id) ?? []
    list.push({
      entity_type: link.entity_type,
      entity_id: link.entity_id,
      folder_id: link.folder_id,
      folder_name: link.folder_id ? (folderNames.get(link.folder_id) ?? null) : null,
    })
    result.set(link.document_id, list)
  }
  return result
}

async function downloadDocument(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  documentId: string,
  role: MembershipRole,
  requestId: string,
): Promise<Response> {
  const { data: doc, error } = await db
    .from('documents')
    .select('id,org_id,bucket,storage_path,status,deleted_at,version,name,mime_type')
    .eq('org_id', orgId)
    .eq('id', documentId)
    .maybeSingle()

  if (error) {
    console.error('Document lookup failed', { request_id: requestId, code: error.code })
    throw new ApiError(500, 'INTERNAL_ERROR', 'Document lookup failed')
  }
  if (!doc || doc.deleted_at) {
    throw new ApiError(404, 'NOT_FOUND', 'Document not found')
  }
  if (role === 'billing') {
    const linksMap = await loadDocumentLinks(db, orgId, [doc.id])
    const links = linksMap.get(doc.id) ?? []
    if (!links.some((l) => BILLING_DOCUMENT_ENTITY_TYPES.has(l.entity_type))) {
      throw new ApiError(404, 'NOT_FOUND', 'Document not found')
    }
  }
  if (doc.status !== 'ready') {
    throw new ApiError(409, 'CONFLICT', 'Document is not ready for download')
  }

  // Preview embeds the signed URL in <img>/<iframe>. Forcing Content-Disposition:
  // attachment (via `download: name`) makes browsers download instead of render —
  // PDFs can enter an unrecoverable download loop. Inline omits that option.
  const inline = wantsInlineDocumentDownload(req) &&
    INLINE_DOCUMENT_MIME_TYPES.has(normalizeMimeType(doc.mime_type ?? ''))
  const admin = serviceRoleClient()
  const signedResult = inline
    ? await admin.storage
      .from(doc.bucket)
      .createSignedUrl(doc.storage_path, SIGNED_DOWNLOAD_SECONDS)
    : await admin.storage
      .from(doc.bucket)
      .createSignedUrl(doc.storage_path, SIGNED_DOWNLOAD_SECONDS, {
        download: doc.name,
      })
  const signed = signedResult.data
  const signError = signedResult.error

  if (signError || !signed?.signedUrl) {
    console.error('Signed download URL failed', {
      request_id: requestId,
      message: signError?.message,
    })
    throw new ApiError(500, 'INTERNAL_ERROR', 'Could not create signed download URL')
  }

  return jsonResponse(
    {
      data: {
        document_id: doc.id,
        signed_url: rewriteStorageSignedUrl(signed.signedUrl),
        expires_in: SIGNED_DOWNLOAD_SECONDS,
        mime_type: doc.mime_type,
        name: doc.name,
      },
    },
    200,
    requestId,
    { etag: etag(doc.version) },
  )
}

async function patchDocument(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  documentId: string,
  requestId: string,
): Promise<Response> {
  const version = parseVersion(req)
  const body = await jsonBody(req)
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 160 || Object.keys(body).some((k) => k !== 'name')) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Document rename validation failed', {
      name: 'Only name (1–160 characters) is writable',
    })
  }

  const { data, error } = await db.rpc('rename_document', {
    p_org_id: orgId,
    p_document_id: documentId,
    p_expected_version: version,
    p_name: name,
  })
  if (error) throw databaseError(error, requestId)
  const document = (data as { document: { version: number } }).document
  return jsonResponse({ data }, 200, requestId, { etag: etag(document.version) })
}

async function moveDocument(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  documentId: string,
  requestId: string,
): Promise<Response> {
  const version = parseVersion(req)
  const body = await jsonBody(req)
  const fields: Record<string, string> = {}
  const entityType = typeof body.entity_type === 'string' ? body.entity_type : ''
  if (!ENTITY_TYPES.has(entityType)) fields.entity_type = 'Must be a supported entity type'

  let entityId = ''
  try {
    entityId = parseUuid(
      typeof body.entity_id === 'string' ? body.entity_id : null,
      'entity_id',
    )
  } catch {
    fields.entity_id = 'Must be a UUID'
  }

  let folderId: string | null = null
  if ('folder_id' in body && body.folder_id !== null) {
    try {
      folderId = parseUuid(
        typeof body.folder_id === 'string' ? body.folder_id : null,
        'folder_id',
      )
    } catch {
      fields.folder_id = 'Must be a UUID or null'
    }
  }

  if (Object.keys(fields).length > 0) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Document move validation failed', fields)
  }

  const { data, error } = await db.rpc('move_document_link', {
    p_org_id: orgId,
    p_document_id: documentId,
    p_entity_type: entityType,
    p_entity_id: entityId,
    p_expected_version: version,
    p_folder_id: folderId,
  })
  if (error) throw databaseError(error, requestId)
  const link = (data as { link: { version: number } }).link
  return jsonResponse({ data }, 200, requestId, { etag: etag(link.version) })
}

async function softDeleteDocument(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  documentId: string,
  requestId: string,
): Promise<Response> {
  const version = parseVersion(req)
  const { error } = await db.rpc('soft_delete_document', {
    p_org_id: orgId,
    p_document_id: documentId,
    p_expected_version: version,
  })
  if (error) throw databaseError(error, requestId)
  return new Response(null, {
    status: 204,
    headers: { 'x-request-id': requestId },
  })
}

async function restoreDocument(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  documentId: string,
  requestId: string,
): Promise<Response> {
  const version = parseVersion(req)
  const { data, error } = await db.rpc('restore_document', {
    p_org_id: orgId,
    p_document_id: documentId,
    p_expected_version: version,
  })
  if (error) throw databaseError(error, requestId)
  const document = (data as { document: { version: number } }).document
  return jsonResponse({ data }, 200, requestId, { etag: etag(document.version) })
}

async function patchFolder(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  folderId: string,
  requestId: string,
): Promise<Response> {
  const version = parseVersion(req)
  const body = await jsonBody(req)
  const hasName = 'name' in body
  const hasParent = 'parent_id' in body
  if (!hasName && !hasParent) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Folder update requires name or parent_id')
  }

  let data: Json | null = null
  if (hasName) {
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > 160) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'Folder name is invalid', {
        name: 'Must be 1–160 characters',
      })
    }
    const renamed = await db.rpc('rename_document_folder', {
      p_org_id: orgId,
      p_folder_id: folderId,
      p_expected_version: version,
      p_name: name,
    })
    if (renamed.error) throw databaseError(renamed.error, requestId)
    data = renamed.data as Json
  }

  if (hasParent) {
    const currentVersion = hasName
      ? (data as { folder: { version: number } }).folder.version
      : version
    let parentId: string | null = null
    if (body.parent_id !== null) {
      parentId = parseUuid(
        typeof body.parent_id === 'string' ? body.parent_id : null,
        'parent_id',
      )
    }
    const moved = await db.rpc('move_document_folder', {
      p_org_id: orgId,
      p_folder_id: folderId,
      p_expected_version: currentVersion,
      p_parent_id: parentId,
    })
    if (moved.error) throw databaseError(moved.error, requestId)
    data = moved.data as Json
  }

  const folder = (data as { folder: { version: number } }).folder
  return jsonResponse({ data }, 200, requestId, { etag: etag(folder.version) })
}

async function softDeleteFolder(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  folderId: string,
  requestId: string,
): Promise<Response> {
  const version = parseVersion(req)
  const { error } = await db.rpc('soft_delete_document_folder', {
    p_org_id: orgId,
    p_folder_id: folderId,
    p_expected_version: version,
  })
  if (error) throw databaseError(error, requestId)
  return new Response(null, {
    status: 204,
    headers: { 'x-request-id': requestId },
  })
}

async function restoreFolder(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  folderId: string,
  requestId: string,
): Promise<Response> {
  const version = parseVersion(req)
  const { data, error } = await db.rpc('restore_document_folder', {
    p_org_id: orgId,
    p_folder_id: folderId,
    p_expected_version: version,
  })
  if (error) throw databaseError(error, requestId)
  const folder = (data as { folder: { version: number } }).folder
  return jsonResponse({ data }, 200, requestId, { etag: etag(folder.version) })
}

export function handleDocuments(
  req: Request,
  db: DatabaseClient,
  path: string,
  orgId: string,
  role: MembershipRole,
  requestId: string,
): Promise<Response> {
  const entityMatch = path.match(
    /^\/api\/v1\/entities\/([a-z]+)\/([0-9a-f-]{36})\/(documents|folders)(?:\/(upload-intent))?$/i,
  )
  if (entityMatch) {
    const entityType = parseDocumentEntityType(entityMatch[1])
    const entityId = parseUuid(entityMatch[2], 'entity_id')
    const resource = entityMatch[3]
    const action = entityMatch[4]

    if (resource === 'documents' && !action) {
      assertCanReadDocuments(role, entityType)
      if (req.method === 'GET') {
        return browseEntityDocuments(req, db, orgId, entityType, entityId, requestId)
      }
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
    }

    if (resource === 'documents' && action === 'upload-intent') {
      assertCanMutateDocuments(role)
      if (req.method === 'POST') {
        return createUploadIntent(req, db, orgId, entityType, entityId, requestId)
      }
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
    }

    if (resource === 'folders') {
      assertCanMutateDocuments(role)
      if (req.method === 'POST') {
        return createFolder(req, db, orgId, entityType, entityId, requestId)
      }
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
    }
  }

  const folderMatch = path.match(
    /^\/api\/v1\/document-folders\/([0-9a-f-]{36})(?:\/(restore))?$/i,
  )
  if (folderMatch) {
    const folderId = parseUuid(folderMatch[1], 'folder_id')
    const action = folderMatch[2]
    assertCanMutateDocuments(role)
    if (action === 'restore') {
      if (req.method === 'POST') return restoreFolder(req, db, orgId, folderId, requestId)
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
    }
    if (req.method === 'PATCH') return patchFolder(req, db, orgId, folderId, requestId)
    if (req.method === 'DELETE') return softDeleteFolder(req, db, orgId, folderId, requestId)
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
  }

  const docMatch = path.match(
    /^\/api\/v1\/documents\/([0-9a-f-]{36})(?:\/(finalize|download|move|restore))?$/i,
  )
  if (docMatch) {
    const documentId = parseUuid(docMatch[1], 'document_id')
    const action = docMatch[2]

    if (action === 'download') {
      assertCanReadDocuments(role)
      if (req.method === 'GET') {
        return downloadDocument(req, db, orgId, documentId, role, requestId)
      }
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
    }

    assertCanMutateDocuments(role)
    if (action === 'finalize') {
      if (req.method === 'POST') {
        return finalizeUpload(req, db, orgId, documentId, requestId)
      }
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
    }
    if (action === 'move') {
      if (req.method === 'POST') return moveDocument(req, db, orgId, documentId, requestId)
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
    }
    if (action === 'restore') {
      if (req.method === 'POST') {
        return restoreDocument(req, db, orgId, documentId, requestId)
      }
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
    }
    if (!action) {
      if (req.method === 'PATCH') {
        return patchDocument(req, db, orgId, documentId, requestId)
      }
      if (req.method === 'DELETE') {
        return softDeleteDocument(req, db, orgId, documentId, requestId)
      }
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
    }
  }

  throw new ApiError(404, 'NOT_FOUND', 'Route not found')
}

export async function listDocumentsForMcp(
  db: DatabaseClient,
  orgId: string,
  role: MembershipRole,
  options: {
    query?: string
    entityType?: string
    entityId?: string
    category?: string
    limit?: number
  },
  requestId: string,
): Promise<{
  data: Array<{
    id: string
    name: string
    category: string
    mime_type: string
    size_bytes: number
    notes: string | null
    status: string
    created_at: string
    updated_at: string
    version: number
    links: Array<{
      entity_type: string
      entity_id: string
      folder_id: string | null
      folder_name: string | null
    }>
  }>
}> {
  if (options.entityType) {
    parseDocumentEntityType(options.entityType)
    assertCanReadDocuments(role, options.entityType)
  } else {
    assertCanReadDocuments(role)
  }

  if (options.category && !CATEGORIES.has(options.category)) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'category is invalid', {
      category: 'Must be a valid document category',
    })
  }

  const limit = typeof options.limit === 'number' && Number.isInteger(options.limit)
    ? Math.max(1, Math.min(100, options.limit))
    : 50

  // Resolve document ID constraints from entity_type / entity_id / billing scope
  let constrainedDocIds: string[] | null = null
  const needLinkFilter = Boolean(options.entityType || options.entityId || role === 'billing')
  if (needLinkFilter) {
    let linkQuery = db
      .from('document_links')
      .select('document_id')
      .eq('org_id', orgId)
      .is('deleted_at', null)

    if (role === 'billing') {
      linkQuery = linkQuery.in('entity_type', Array.from(BILLING_DOCUMENT_ENTITY_TYPES))
    }
    if (options.entityType) {
      linkQuery = linkQuery.eq('entity_type', options.entityType)
      if (options.entityType === 'organisation' && !options.entityId) {
        linkQuery = linkQuery.eq('entity_id', orgId)
      }
    }
    if (options.entityId) {
      linkQuery = linkQuery.eq('entity_id', parseUuid(options.entityId, 'entity_id'))
    }

    const { data: matchedLinks, error: linkErr } = await linkQuery.limit(500)
    if (linkErr) {
      console.error('Document link lookup failed', { request_id: requestId, code: linkErr.code })
      throw new ApiError(500, 'INTERNAL_ERROR', 'Document lookup failed')
    }
    constrainedDocIds = Array.from(new Set((matchedLinks ?? []).map((l) => l.document_id)))
    if (constrainedDocIds.length === 0) {
      return { data: [] }
    }
  }

  let docQuery = db
    .from('documents')
    .select('id,name,category,mime_type,size_bytes,notes,status,created_at,updated_at,version')
    .eq('org_id', orgId)
    .eq('status', 'ready')
    .is('deleted_at', null)

  if (constrainedDocIds) {
    docQuery = docQuery.in('id', constrainedDocIds)
  }
  if (options.category) {
    docQuery = docQuery.eq('category', options.category)
  }
  if (options.query) {
    const cleaned = options.query.replace(/[%_,()\\]/g, ' ').replace(/\s+/g, ' ').trim()
    if (cleaned) {
      const pattern = `%${cleaned}%`
      docQuery = docQuery.or(`name.ilike.${pattern},notes.ilike.${pattern}`)
    }
  }

  const { data: docs, error: docErr } = await docQuery
    .order('updated_at', { ascending: false })
    .limit(limit)

  if (docErr) {
    console.error('Document list failed', { request_id: requestId, code: docErr.code })
    throw new ApiError(500, 'INTERNAL_ERROR', 'Document lookup failed')
  }

  const docIds = (docs ?? []).map((d) => d.id)
  const linksByDoc = await loadDocumentLinks(db, orgId, docIds)

  return {
    data: (docs ?? []).map((d) => ({
      ...d,
      links: (linksByDoc.get(d.id) ?? []).filter(
        (l) => role !== 'billing' || BILLING_DOCUMENT_ENTITY_TYPES.has(l.entity_type),
      ),
    })),
  }
}

export async function readDocumentForMcp(
  db: DatabaseClient,
  orgId: string,
  role: MembershipRole,
  documentId: string,
  options: { offset?: number; maxChars?: number },
  requestId: string,
): Promise<Record<string, unknown>> {
  assertCanReadDocuments(role)

  const { data: doc, error } = await db
    .from('documents')
    .select(
      'id,org_id,bucket,storage_path,status,deleted_at,version,name,category,mime_type,size_bytes,notes,created_at,updated_at',
    )
    .eq('org_id', orgId)
    .eq('id', documentId)
    .maybeSingle()

  if (error) {
    console.error('Document lookup failed', { request_id: requestId, code: error.code })
    throw new ApiError(500, 'INTERNAL_ERROR', 'Document lookup failed')
  }
  if (!doc || doc.deleted_at) {
    throw new ApiError(404, 'NOT_FOUND', 'Document not found')
  }

  const linksMap = await loadDocumentLinks(db, orgId, [doc.id])
  const allLinks = linksMap.get(doc.id) ?? []
  if (role === 'billing' && !allLinks.some((l) => BILLING_DOCUMENT_ENTITY_TYPES.has(l.entity_type))) {
    throw new ApiError(404, 'NOT_FOUND', 'Document not found')
  }
  const visibleLinks = role === 'billing'
    ? allLinks.filter((l) => BILLING_DOCUMENT_ENTITY_TYPES.has(l.entity_type))
    : allLinks

  if (doc.status !== 'ready') {
    throw new ApiError(409, 'CONFLICT', 'Document is not ready for reading')
  }

  const documentMeta = {
    id: doc.id,
    name: doc.name,
    category: doc.category,
    mime_type: doc.mime_type,
    size_bytes: doc.size_bytes,
    notes: doc.notes,
    created_at: doc.created_at,
    updated_at: doc.updated_at,
    version: doc.version,
  }

  if (doc.size_bytes > MAX_DOCUMENT_EXTRACT_BYTES) {
    return {
      document: documentMeta,
      links: visibleLinks,
      extraction_status: 'unsupported_format',
      warning:
        `Document is ${(doc.size_bytes / (1024 * 1024)).toFixed(1)} MB, which exceeds the ${
          MAX_DOCUMENT_EXTRACT_BYTES / (1024 * 1024)
        } MB limit for in-assistant text extraction.`,
      total_chars: 0,
      offset: 0,
      returned_chars: 0,
      truncated: false,
      next_offset: null,
      text: '',
    }
  }

  const admin = serviceRoleClient()
  const { data: blob, error: storageError } = await admin.storage
    .from(doc.bucket)
    .download(doc.storage_path)

  if (storageError || !blob) {
    console.error('Document storage download failed', {
      request_id: requestId,
      message: storageError?.message,
    })
    throw new ApiError(500, 'INTERNAL_ERROR', 'Could not download document from storage')
  }

  const bytes = new Uint8Array(await blob.arrayBuffer())
  const extracted = await extractDocumentText(bytes, doc.mime_type, doc.name)
  const sliced = sliceExtractedText(extracted.text, options.offset, options.maxChars)

  return {
    document: documentMeta,
    links: visibleLinks,
    extraction_status: extracted.status,
    ...(extracted.page_count !== undefined ? { page_count: extracted.page_count } : {}),
    ...(extracted.warning ? { warning: extracted.warning } : {}),
    ...sliced,
  }
}
