import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json, MembershipRow, OrganisationRow } from '../_shared/database.ts'
import { ApiError, etag, jsonBody, jsonResponse, parseVersion } from './http.ts'
import { rewriteStorageSignedUrl } from './documents.ts'

type DatabaseClient = SupabaseClient<Database>
type Theme = 'system' | 'light' | 'dark'

const THEMES = new Set<Theme>(['system', 'light', 'dark'])

const ORG_ASSETS_BUCKET = 'org-assets'
const LOGO_MAX_BYTES = 2_097_152
const SIGNED_UPLOAD_SECONDS = 3600
/** Logos live in persistent chrome (org switcher); keep URLs valid for a workday. */
const SIGNED_DOWNLOAD_SECONDS = 60 * 60 * 24
const LOGO_MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
}

const ORG_SUMMARY =
  'id,name,legal_name,slug,logo_path,default_currency,timezone,locale,country_code,theme_default,version,created_at,updated_at,deleted_at'

const ORG_CONFIG =
  'id,name,legal_name,slug,logo_path,billing_email,phone,website_url,tax_identifier,registration_number,address_line1,address_line2,city,region,postal_code,default_currency,timezone,locale,country_code,theme_default,business_summary,settings,version,created_at,updated_at,deleted_at'

const ORG_BRANDING =
  'id,name,legal_name,slug,logo_path,billing_email,phone,website_url,tax_identifier,registration_number,address_line1,address_line2,city,region,postal_code,country_code,version'

function isValidTimezone(value: string): boolean {
  // V8's supportedValuesOf('timeZone') often omits the literal "UTC"
  // (preferring Etc/UTC). Accept both — create_organisation defaults to UTC.
  if (value === 'UTC' || value === 'Etc/UTC') return true
  try {
    // Deno / modern V8 expose IANA zones.
    const supported = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] })
      .supportedValuesOf?.('timeZone')
    if (supported) return supported.includes(value)
  } catch {
    // fall through
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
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

function assertOwner(role: MembershipRow['role']): void {
  if (role !== 'owner') {
    throw new ApiError(403, 'FORBIDDEN', 'Only owners can manage organisation branding')
  }
}

function nullableTrimmedString(
  value: unknown,
  key: string,
  max: number,
  fields: Record<string, string>,
): string | null | undefined {
  if (value === undefined) return undefined
  if (value !== null && typeof value !== 'string') {
    fields[key] = 'Must be a string or null'
    return undefined
  }
  if (typeof value === 'string' && value.trim().length > max) {
    fields[key] = `Must not exceed ${max} characters`
    return undefined
  }
  return typeof value === 'string' ? value.trim() || null : null
}

async function signedLogoUrl(logoPath: string | null): Promise<string | null> {
  if (!logoPath) return null
  const admin = serviceRoleClient()
  const { data, error } = await admin.storage
    .from(ORG_ASSETS_BUCKET)
    .createSignedUrl(logoPath, SIGNED_DOWNLOAD_SECONDS)
  if (error || !data?.signedUrl) {
    console.error('Signed logo URL failed', { message: error?.message })
    return null
  }
  return rewriteStorageSignedUrl(data.signedUrl)
}

async function withLogoUrl<T extends { logo_path: string | null }>(
  row: T,
): Promise<T & { logo_url: string | null }> {
  return {
    ...row,
    logo_url: await signedLogoUrl(row.logo_path),
  }
}

async function organisationDiscoveryPayload(organisation: {
  id: string
  name: string
  slug: string
  logo_path: string | null
  default_currency: string
  timezone: string
  locale: string
  country_code: string
  theme_default: Theme
  version?: number
}) {
  return {
    id: organisation.id,
    name: organisation.name,
    slug: organisation.slug,
    logo_path: organisation.logo_path,
    logo_url: await signedLogoUrl(organisation.logo_path),
    default_currency: organisation.default_currency,
    timezone: organisation.timezone,
    locale: organisation.locale,
    country_code: organisation.country_code,
    theme_default: organisation.theme_default,
    ...(organisation.version !== undefined ? { version: organisation.version } : {}),
  }
}

export function validateOrganisationCreateBody(
  body: Record<string, unknown>,
): {
  name: string
  slug: string
  country_code: string
  default_currency: string
  timezone: string
  locale: string
} {
  const fields: Record<string, string> = {}
  const writable = new Set([
    'name',
    'slug',
    'country_code',
    'default_currency',
    'timezone',
    'locale',
  ])
  for (const key of Object.keys(body)) {
    if (!writable.has(key)) fields[key] = 'Unknown field'
  }

  const name = body.name
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 200) {
    fields.name = 'Must be a non-empty string up to 200 characters'
  }

  const slug = body.slug
  if (typeof slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    fields.slug = 'Must be a lowercase kebab-case slug'
  }

  const country = body.country_code
  if (typeof country !== 'string' || !/^[A-Za-z]{2}$/.test(country)) {
    fields.country_code = 'Must be a 2-letter ISO country code'
  }

  let currency = 'GBP'
  if ('default_currency' in body) {
    const value = body.default_currency
    if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value)) {
      fields.default_currency = 'Must be a 3-letter uppercase ISO currency code'
    } else {
      currency = value
    }
  }

  let timezone = 'UTC'
  if ('timezone' in body) {
    const value = body.timezone
    if (typeof value !== 'string' || !value.trim() || !isValidTimezone(value.trim())) {
      fields.timezone = 'Must be a valid IANA timezone'
    } else {
      timezone = value.trim()
    }
  }

  let locale = 'en-GB'
  if ('locale' in body) {
    const value = body.locale
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 32) {
      fields.locale = 'Must be a non-empty locale string'
    } else {
      locale = value.trim()
    }
  }

  if (Object.keys(fields).length > 0) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Organisation validation failed', fields)
  }

  return {
    name: (name as string).trim(),
    slug: slug as string,
    country_code: (country as string).toUpperCase(),
    default_currency: currency,
    timezone,
    locale,
  }
}

export function validateOrganisationConfigurationBody(
  body: Record<string, unknown>,
): Partial<{
  name: string
  legal_name: string | null
  logo_path: string | null
  billing_email: string | null
  phone: string | null
  website_url: string | null
  tax_identifier: string | null
  registration_number: string | null
  address_line1: string | null
  address_line2: string | null
  city: string | null
  region: string | null
  postal_code: string | null
  default_currency: string
  timezone: string
  locale: string
  country_code: string
  theme_default: Theme
  business_summary: string | null
  settings: Json
}> {
  const fields: Record<string, string> = {}
  const writable = new Set([
    'name',
    'legal_name',
    'logo_path',
    'billing_email',
    'phone',
    'website_url',
    'tax_identifier',
    'registration_number',
    'address_line1',
    'address_line2',
    'city',
    'region',
    'postal_code',
    'default_currency',
    'timezone',
    'locale',
    'country_code',
    'theme_default',
    'business_summary',
    'settings',
  ])
  const output: Record<string, unknown> = {}

  for (const key of Object.keys(body)) {
    if (!writable.has(key)) fields[key] = 'Unknown field'
  }
  if (Object.keys(body).length === 0) {
    fields._ = 'At least one field is required'
  }

  if ('name' in body) {
    const value = body.name
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 200) {
      fields.name = 'Must be a non-empty string up to 200 characters'
    } else {
      output.name = value.trim()
    }
  }

  for (
    const key of [
      'legal_name',
      'logo_path',
      'phone',
      'website_url',
      'tax_identifier',
      'registration_number',
    ] as const
  ) {
    if (key in body) {
      const value = body[key]
      if (value !== null && typeof value !== 'string') {
        fields[key] = 'Must be a string or null'
      } else if (typeof value === 'string' && value.trim().length > 500) {
        fields[key] = 'Must not exceed 500 characters'
      } else {
        output[key] = typeof value === 'string' ? value.trim() || null : null
      }
    }
  }

  const addressFields: Array<[string, number]> = [
    ['address_line1', 200],
    ['address_line2', 200],
    ['city', 120],
    ['region', 120],
    ['postal_code', 32],
  ]
  for (const [key, max] of addressFields) {
    if (key in body) {
      const parsed = nullableTrimmedString(body[key], key, max, fields)
      if (parsed !== undefined && !fields[key]) output[key] = parsed
    }
  }

  if ('billing_email' in body) {
    const value = body.billing_email
    if (value !== null && (typeof value !== 'string' || !value.includes('@'))) {
      fields.billing_email = 'Must be an email address or null'
    } else {
      output.billing_email = typeof value === 'string' ? value.trim().toLowerCase() : null
    }
  }

  if ('default_currency' in body) {
    const value = body.default_currency
    if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value)) {
      fields.default_currency = 'Must be a 3-letter uppercase ISO currency code'
    } else {
      output.default_currency = value
    }
  }

  if ('timezone' in body) {
    const value = body.timezone
    if (typeof value !== 'string' || !value.trim() || !isValidTimezone(value.trim())) {
      fields.timezone = 'Must be a valid IANA timezone'
    } else {
      output.timezone = value.trim()
    }
  }

  if ('locale' in body) {
    const value = body.locale
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 32) {
      fields.locale = 'Must be a non-empty locale string'
    } else {
      output.locale = value.trim()
    }
  }

  if ('country_code' in body) {
    const value = body.country_code
    if (typeof value !== 'string' || !/^[A-Za-z]{2}$/.test(value)) {
      fields.country_code = 'Must be a 2-letter ISO country code'
    } else {
      output.country_code = value.toUpperCase()
    }
  }

  if ('theme_default' in body) {
    const value = body.theme_default
    if (typeof value !== 'string' || !THEMES.has(value as Theme)) {
      fields.theme_default = 'Must be system, light, or dark'
    } else {
      output.theme_default = value
    }
  }

  if ('business_summary' in body) {
    const parsed = nullableTrimmedString(body.business_summary, 'business_summary', 4000, fields)
    if (parsed !== undefined && !fields.business_summary) output.business_summary = parsed
  }

  if ('settings' in body) {
    const value = body.settings
    if (
      value === null ||
      typeof value !== 'object' ||
      Array.isArray(value)
    ) {
      fields.settings = 'Must be a JSON object'
    } else {
      output.settings = value as Json
    }
  }

  if (Object.keys(fields).length > 0) {
    throw new ApiError(
      422,
      'VALIDATION_ERROR',
      'Organisation configuration validation failed',
      fields,
    )
  }

  return output as ReturnType<typeof validateOrganisationConfigurationBody>
}

export function validateLogoUploadIntentBody(
  body: Record<string, unknown>,
): { mime_type: string; size_bytes: number } {
  const fields: Record<string, string> = {}
  const writable = new Set(['mime_type', 'size_bytes'])
  for (const key of Object.keys(body)) {
    if (!writable.has(key)) fields[key] = 'Unknown field'
  }

  const mime = body.mime_type
  if (typeof mime !== 'string' || !LOGO_MIME_TO_EXT[mime]) {
    fields.mime_type = 'Must be image/png, image/jpeg, or image/webp'
  }

  const size = body.size_bytes
  if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0) {
    fields.size_bytes = 'Must be a positive integer'
  } else if (size > LOGO_MAX_BYTES) {
    fields.size_bytes = `Must not exceed ${LOGO_MAX_BYTES} bytes`
  }

  if (Object.keys(fields).length > 0) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Logo upload intent validation failed', fields)
  }

  return {
    mime_type: mime as string,
    size_bytes: size as number,
  }
}

function databaseError(error: { code?: string; message?: string }, requestId: string): ApiError {
  if (error.code === '23505') {
    return new ApiError(409, 'CONFLICT', 'Organisation slug is already in use')
  }
  console.error('Organisation operation failed', {
    request_id: requestId,
    code: error.code ?? 'unknown',
  })
  return new ApiError(500, 'INTERNAL_ERROR', 'The organisation operation failed')
}

export async function listOrganisations(
  db: DatabaseClient,
  userId: string,
  requestId: string,
): Promise<Response> {
  const { data: memberships, error } = await db
    .from('memberships')
    .select('id,org_id,role,status,joined_at,created_at,updated_at')
    .eq('user_id', userId)
    .eq('status', 'active')
    .order('joined_at', { ascending: true })

  if (error) throw databaseError(error, requestId)

  const rows = memberships ?? []
  if (rows.length === 0) {
    return jsonResponse({ data: [] }, 200, requestId)
  }

  const orgIds = rows.map((row) => row.org_id)
  const { data: orgs, error: orgError } = await db
    .from('organisations')
    .select(ORG_SUMMARY)
    .in('id', orgIds)
    .is('deleted_at', null)

  if (orgError) throw databaseError(orgError, requestId)

  const byId = new Map((orgs ?? []).map((org) => [org.id, org]))
  const data = (
    await Promise.all(
      rows.map(async (membership) => {
        const organisation = byId.get(membership.org_id)
        if (!organisation) return null
        return {
          membership: {
            id: membership.id,
            role: membership.role,
            status: membership.status,
            joined_at: membership.joined_at,
          },
          organisation: await organisationDiscoveryPayload(organisation),
        }
      }),
    )
  ).filter((row) => row !== null)

  return jsonResponse({ data }, 200, requestId)
}

export async function createOrganisation(
  req: Request,
  db: DatabaseClient,
  userId: string,
  requestId: string,
): Promise<Response> {
  const payload = validateOrganisationCreateBody(await jsonBody(req))
  const { data: organisation, error } = await db.rpc('create_organisation', {
    p_name: payload.name,
    p_slug: payload.slug,
    p_country_code: payload.country_code,
    p_default_currency: payload.default_currency,
    p_timezone: payload.timezone,
    p_locale: payload.locale,
  })
  if (error) throw databaseError(error, requestId)
  if (!organisation) {
    throw new ApiError(500, 'INTERNAL_ERROR', 'Organisation creation returned no row')
  }

  const { data: membership, error: membershipError } = await db
    .from('memberships')
    .select('id,role,status,joined_at')
    .eq('org_id', organisation.id)
    .eq('user_id', userId)
    .eq('status', 'active')
    .maybeSingle()

  if (membershipError) throw databaseError(membershipError, requestId)
  if (!membership) {
    throw new ApiError(500, 'INTERNAL_ERROR', 'Owner membership was not created')
  }

  return jsonResponse(
    {
      data: {
        organisation: await organisationDiscoveryPayload(organisation),
        membership,
      },
    },
    201,
    requestId,
    {
      etag: etag(organisation.version),
      location: `/api/v1/organisation/configuration`,
    },
  )
}

export async function getOrganisationConfiguration(
  db: DatabaseClient,
  orgId: string,
  requestId: string,
): Promise<Response> {
  const { data, error } = await db
    .from('organisations')
    .select(ORG_CONFIG)
    .eq('id', orgId)
    .is('deleted_at', null)
    .maybeSingle()

  if (error) throw databaseError(error, requestId)
  if (!data) throw new ApiError(404, 'NOT_FOUND', 'Organisation not found')
  const payload = await withLogoUrl(data)
  return jsonResponse({ data: payload }, 200, requestId, { etag: etag(data.version) })
}

export async function getOrganisationBranding(
  db: DatabaseClient,
  orgId: string,
  requestId: string,
): Promise<Response> {
  const { data, error } = await db
    .from('organisations')
    .select(ORG_BRANDING)
    .eq('id', orgId)
    .is('deleted_at', null)
    .maybeSingle()

  if (error) throw databaseError(error, requestId)
  if (!data) throw new ApiError(404, 'NOT_FOUND', 'Organisation not found')
  const payload = await withLogoUrl(data)
  return jsonResponse({ data: payload }, 200, requestId, { etag: etag(data.version) })
}

export async function patchOrganisationConfiguration(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  requestId: string,
): Promise<Response> {
  const version = parseVersion(req)
  const { data: current, error: currentError } = await db
    .from('organisations')
    .select('id,version')
    .eq('id', orgId)
    .is('deleted_at', null)
    .maybeSingle()

  if (currentError) throw databaseError(currentError, requestId)
  if (!current) throw new ApiError(404, 'NOT_FOUND', 'Organisation not found')
  if (current.version !== version) {
    throw new ApiError(412, 'PRECONDITION_FAILED', 'Organisation version does not match If-Match')
  }

  const payload = validateOrganisationConfigurationBody(await jsonBody(req))
  const { data, error } = await db
    .from('organisations')
    .update(payload as Database['public']['Tables']['organisations']['Update'])
    .eq('id', orgId)
    .eq('version', version)
    .is('deleted_at', null)
    .select(ORG_CONFIG)
    .maybeSingle()

  if (error) throw databaseError(error, requestId)
  if (!data) {
    throw new ApiError(412, 'PRECONDITION_FAILED', 'Organisation version does not match If-Match')
  }
  const response = await withLogoUrl(data)
  return jsonResponse({ data: response }, 200, requestId, { etag: etag(data.version) })
}

export async function createLogoUploadIntent(
  req: Request,
  orgId: string,
  requestId: string,
): Promise<Response> {
  const body = validateLogoUploadIntentBody(await jsonBody(req))
  const ext = LOGO_MIME_TO_EXT[body.mime_type]
  const path = `org/${orgId}/branding/logo.${ext}`

  const admin = serviceRoleClient()
  // Overwrite in place: deleting first would break the current logo if the upload never lands.
  const { data: signed, error: signError } = await admin.storage
    .from(ORG_ASSETS_BUCKET)
    .createSignedUploadUrl(path, { upsert: true })

  if (signError || !signed) {
    console.error('Signed logo upload URL failed', {
      request_id: requestId,
      message: signError?.message,
    })
    throw new ApiError(500, 'INTERNAL_ERROR', 'Could not create signed upload URL')
  }

  return jsonResponse(
    {
      data: {
        bucket: ORG_ASSETS_BUCKET,
        path,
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
  )
}

export async function finalizeLogoUpload(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  requestId: string,
): Promise<Response> {
  const version = parseVersion(req)
  const body = (await jsonBody(req).catch(() => ({}))) as Record<string, unknown>
  const path = body.path
  if (typeof path !== 'string' || !path.startsWith(`org/${orgId}/branding/logo.`)) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Logo path is invalid', {
      path: 'Must be an org branding logo path for this organisation',
    })
  }

  const { data: current, error: currentError } = await db
    .from('organisations')
    .select('id,version,logo_path')
    .eq('id', orgId)
    .is('deleted_at', null)
    .maybeSingle()

  if (currentError) throw databaseError(currentError, requestId)
  if (!current) throw new ApiError(404, 'NOT_FOUND', 'Organisation not found')
  if (current.version !== version) {
    throw new ApiError(412, 'PRECONDITION_FAILED', 'Organisation version does not match If-Match')
  }

  const admin = serviceRoleClient()
  const { data: listed, error: listError } = await admin.storage
    .from(ORG_ASSETS_BUCKET)
    .list(`org/${orgId}/branding`, { search: path.split('/').pop() })
  if (listError) {
    console.error('Logo object lookup failed', {
      request_id: requestId,
      message: listError.message,
    })
    throw new ApiError(500, 'INTERNAL_ERROR', 'Could not verify uploaded logo')
  }
  const fileName = path.split('/').pop()
  const found = (listed ?? []).some((item) => item.name === fileName)
  if (!found) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Uploaded logo object was not found', {
      path: 'Upload the file before finalizing',
    })
  }

  const previousPath = current.logo_path
  const { data, error } = await db
    .from('organisations')
    .update({ logo_path: path } as Database['public']['Tables']['organisations']['Update'])
    .eq('id', orgId)
    .eq('version', version)
    .is('deleted_at', null)
    .select(ORG_CONFIG)
    .maybeSingle()

  if (error) throw databaseError(error, requestId)
  if (!data) {
    throw new ApiError(412, 'PRECONDITION_FAILED', 'Organisation version does not match If-Match')
  }

  if (previousPath && previousPath !== path) {
    await admin.storage.from(ORG_ASSETS_BUCKET).remove([previousPath])
  }

  const response = await withLogoUrl(data)
  return jsonResponse({ data: response }, 200, requestId, { etag: etag(data.version) })
}

export async function deleteOrganisationLogo(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  requestId: string,
): Promise<Response> {
  const version = parseVersion(req)
  const { data: current, error: currentError } = await db
    .from('organisations')
    .select('id,version,logo_path')
    .eq('id', orgId)
    .is('deleted_at', null)
    .maybeSingle()

  if (currentError) throw databaseError(currentError, requestId)
  if (!current) throw new ApiError(404, 'NOT_FOUND', 'Organisation not found')
  if (current.version !== version) {
    throw new ApiError(412, 'PRECONDITION_FAILED', 'Organisation version does not match If-Match')
  }

  const previousPath = current.logo_path
  const { data, error } = await db
    .from('organisations')
    .update({ logo_path: null } as Database['public']['Tables']['organisations']['Update'])
    .eq('id', orgId)
    .eq('version', version)
    .is('deleted_at', null)
    .select(ORG_CONFIG)
    .maybeSingle()

  if (error) throw databaseError(error, requestId)
  if (!data) {
    throw new ApiError(412, 'PRECONDITION_FAILED', 'Organisation version does not match If-Match')
  }

  if (previousPath) {
    const admin = serviceRoleClient()
    await admin.storage.from(ORG_ASSETS_BUCKET).remove([previousPath])
  }

  const response = await withLogoUrl(data)
  return jsonResponse({ data: response }, 200, requestId, { etag: etag(data.version) })
}

export function handleOrganisations(
  req: Request,
  db: DatabaseClient,
  path: string,
  userId: string,
  requestId: string,
): Promise<Response> {
  if (path === '/api/v1/organisations') {
    if (req.method === 'GET') return listOrganisations(db, userId, requestId)
    if (req.method === 'POST') return createOrganisation(req, db, userId, requestId)
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for organisations')
  }
  throw new ApiError(404, 'NOT_FOUND', 'Route not found')
}

export function handleOrganisationConfiguration(
  req: Request,
  db: DatabaseClient,
  path: string,
  orgId: string,
  role: MembershipRow['role'],
  requestId: string,
): Promise<Response> {
  if (path !== '/api/v1/organisation/configuration') {
    throw new ApiError(404, 'NOT_FOUND', 'Route not found')
  }
  if (req.method === 'GET') {
    return getOrganisationConfiguration(db, orgId, requestId)
  }
  if (req.method === 'PATCH') {
    if (role !== 'owner') {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'Only owners can update organisation configuration',
      )
    }
    return patchOrganisationConfiguration(req, db, orgId, requestId)
  }
  throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for organisation configuration')
}

export function handleOrganisationBranding(
  req: Request,
  db: DatabaseClient,
  path: string,
  orgId: string,
  requestId: string,
): Promise<Response> {
  if (path !== '/api/v1/organisation/branding') {
    throw new ApiError(404, 'NOT_FOUND', 'Route not found')
  }
  if (req.method === 'GET') {
    return getOrganisationBranding(db, orgId, requestId)
  }
  throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for organisation branding')
}

export function handleOrganisationLogo(
  req: Request,
  db: DatabaseClient,
  path: string,
  orgId: string,
  role: MembershipRow['role'],
  requestId: string,
): Promise<Response> {
  assertOwner(role)

  if (path === '/api/v1/organisation/logo/upload-intent') {
    if (req.method === 'POST') return createLogoUploadIntent(req, orgId, requestId)
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for logo upload intent')
  }
  if (path === '/api/v1/organisation/logo/finalize') {
    if (req.method === 'POST') return finalizeLogoUpload(req, db, orgId, requestId)
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for logo finalize')
  }
  if (path === '/api/v1/organisation/logo') {
    if (req.method === 'DELETE') return deleteOrganisationLogo(req, db, orgId, requestId)
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for organisation logo')
  }
  throw new ApiError(404, 'NOT_FOUND', 'Route not found')
}

export type { OrganisationRow, Theme }
