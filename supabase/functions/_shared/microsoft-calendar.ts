/**
 * Microsoft 365 / Outlook Calendar client via Microsoft Graph API v1.0.
 *
 * Reuses MICROSOFT_MAILBOX_CLIENT_ID / MICROSOFT_MAILBOX_CLIENT_SECRET /
 * MICROSOFT_MAILBOX_REDIRECT_URI by default when MICROSOFT_CALENDAR_* overrides
 * are not set, so self-hosted deployments only need one Entra ID App Registration.
 */

import {
  type GoogleCalendarClient,
  type GoogleEventInput,
  type GoogleTokenBlob,
  isCalendarSyncStubMode,
} from './google-calendar.ts'

export const MICROSOFT_CALENDAR_OAUTH_STATE_PREFIX = 'cal_ms_'

const MICROSOFT_CALENDAR_SCOPES = [
  'offline_access',
  'openid',
  'email',
  'https://graph.microsoft.com/Calendars.ReadWrite',
].join(' ')

const GRAPH_BASE_URL = 'https://graph.microsoft.com/v1.0'

export type MicrosoftCalendarClient = GoogleCalendarClient

export interface MicrosoftCalendarOAuthConfig {
  clientId: string
  clientSecret: string
  redirectUri: string
  tenantId: string
}

export function resolveMicrosoftCalendarOAuthConfig(
  getEnv: (key: string) => string | undefined = (key) => Deno.env.get(key),
): MicrosoftCalendarOAuthConfig {
  const clientId = (
    getEnv('MICROSOFT_CALENDAR_CLIENT_ID') ??
      getEnv('MICROSOFT_MAILBOX_CLIENT_ID') ??
      ''
  ).trim()
  const clientSecret = (
    getEnv('MICROSOFT_CALENDAR_CLIENT_SECRET') ??
      getEnv('MICROSOFT_MAILBOX_CLIENT_SECRET') ??
      ''
  ).trim()
  const redirectUri = (
    getEnv('MICROSOFT_CALENDAR_REDIRECT_URI') ??
      getEnv('MICROSOFT_MAILBOX_REDIRECT_URI') ??
      ''
  ).trim()
  const tenantId = (
    getEnv('MICROSOFT_CALENDAR_TENANT_ID') ??
      getEnv('MICROSOFT_MAILBOX_TENANT_ID') ??
      'common'
  ).trim() || 'common'

  return { clientId, clientSecret, redirectUri, tenantId }
}

export function buildMicrosoftCalendarAuthUrl(params: {
  clientId: string
  redirectUri: string
  state: string
  tenantId?: string
}): string {
  const tenant = (params.tenantId ?? 'common').trim() || 'common'
  const url = new URL(
    `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize`,
  )
  url.searchParams.set('client_id', params.clientId)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('redirect_uri', params.redirectUri)
  url.searchParams.set('response_mode', 'query')
  url.searchParams.set('scope', MICROSOFT_CALENDAR_SCOPES)
  url.searchParams.set('state', params.state)
  url.searchParams.set('prompt', 'select_account')
  return url.toString()
}

function emailFromIdToken(idToken: string | undefined): string | null {
  if (!idToken) return null
  try {
    const payloadPart = idToken.split('.')[1]
    if (!payloadPart) return null
    const padded = payloadPart + '='.repeat((4 - (payloadPart.length % 4)) % 4)
    const payload = JSON.parse(
      atob(padded.replace(/-/g, '+').replace(/_/g, '/')),
    ) as { email?: string; preferred_username?: string; upn?: string }
    for (const candidate of [payload.email, payload.preferred_username, payload.upn]) {
      const email = (candidate ?? '').trim().toLowerCase()
      if (email.includes('@')) return email
    }
  } catch {
    // ignore id_token parse errors
  }
  return null
}

async function fetchCalendarOwnerEmail(
  accessToken: string,
  fetchImpl: typeof fetch,
): Promise<string | null> {
  try {
    const res = await fetchImpl(`${GRAPH_BASE_URL}/me/calendar?$select=owner`, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return null
    const json = await res.json() as { owner?: { address?: string } }
    const email = (json.owner?.address ?? '').trim().toLowerCase()
    return email.includes('@') ? email : null
  } catch {
    return null
  }
}

export async function exchangeMicrosoftCalendarAuthCode(
  code: string,
  options: {
    getEnv?: (key: string) => string | undefined
    fetchImpl?: typeof fetch
  } = {},
): Promise<GoogleTokenBlob & { account_email?: string }> {
  const getEnv = options.getEnv ?? ((key) => Deno.env.get(key))
  const fetchImpl = options.fetchImpl ?? fetch
  const { clientId, clientSecret, redirectUri, tenantId } = resolveMicrosoftCalendarOAuthConfig(
    getEnv,
  )
  if (!clientId || !clientSecret || !redirectUri) {
    throw new Error('Microsoft Calendar OAuth env vars are not configured')
  }

  const tokenUrl = `https://login.microsoftonline.com/${
    encodeURIComponent(tenantId)
  }/oauth2/v2.0/token`
  const res = await fetchImpl(tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      scope: MICROSOFT_CALENDAR_SCOPES,
    }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) {
    throw new Error(`Microsoft token exchange failed (${res.status})`)
  }
  const data = await res.json() as {
    access_token?: string
    refresh_token?: string
    expires_in?: number
    id_token?: string
  }
  if (!data.access_token && !data.refresh_token) {
    throw new Error('Microsoft token exchange missing tokens')
  }

  const expiry = data.expires_in
    ? new Date(Date.now() + data.expires_in * 1000).toISOString()
    : undefined

  let accountEmail = emailFromIdToken(data.id_token)
  if (!accountEmail && data.access_token) {
    accountEmail = await fetchCalendarOwnerEmail(data.access_token, fetchImpl)
  }

  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expiry,
    account_email: accountEmail ?? undefined,
  }
}

export async function refreshMicrosoftCalendarAccessToken(
  refreshToken: string,
  options: {
    getEnv?: (key: string) => string | undefined
    fetchImpl?: typeof fetch
  } = {},
): Promise<{ access_token: string; expiry?: string; refresh_token?: string }> {
  const getEnv = options.getEnv ?? ((key) => Deno.env.get(key))
  const fetchImpl = options.fetchImpl ?? fetch
  const { clientId, clientSecret, tenantId } = resolveMicrosoftCalendarOAuthConfig(getEnv)
  if (!clientId || !clientSecret) {
    throw new Error('Microsoft Calendar OAuth env vars are not configured')
  }

  const tokenUrl = `https://login.microsoftonline.com/${
    encodeURIComponent(tenantId)
  }/oauth2/v2.0/token`
  const res = await fetchImpl(tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
      scope: MICROSOFT_CALENDAR_SCOPES,
    }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) {
    throw new Error(`Microsoft token refresh failed (${res.status})`)
  }
  const data = await res.json() as {
    access_token?: string
    expires_in?: number
    refresh_token?: string
  }
  if (!data.access_token) {
    throw new Error('Microsoft token refresh returned no access_token')
  }
  return {
    access_token: data.access_token,
    expiry: data.expires_in
      ? new Date(Date.now() + data.expires_in * 1000).toISOString()
      : undefined,
    refresh_token: data.refresh_token,
  }
}

async function ensureMicrosoftAccessToken(
  blob: GoogleTokenBlob,
  getEnv: (key: string) => string | undefined,
  fetchImpl: typeof fetch,
  onRotate?: (next: GoogleTokenBlob) => Promise<void>,
): Promise<string> {
  if (blob.stub) throw new Error('Stub token used with live Microsoft client')
  const now = Date.now()
  const expiryMs = blob.expiry ? Date.parse(blob.expiry) : NaN
  if (blob.access_token && Number.isFinite(expiryMs) && expiryMs > now + 60_000) {
    return blob.access_token
  }
  if (!blob.refresh_token) throw new Error('Missing Microsoft refresh_token')
  const refreshed = await refreshMicrosoftCalendarAccessToken(blob.refresh_token, {
    getEnv,
    fetchImpl,
  })
  const next: GoogleTokenBlob = {
    ...blob,
    access_token: refreshed.access_token,
    expiry: refreshed.expiry,
    refresh_token: refreshed.refresh_token ?? blob.refresh_token,
  }
  if (onRotate) await onRotate(next)
  return refreshed.access_token
}

/**
 * Formats an ISO timestamp for Microsoft Graph `dateTimeTimeZone`.
 * Graph rejects trailing `Z` when `timeZone` is explicitly `'UTC'`.
 */
export function toGraphUtcDateTime(iso: string): { dateTime: string; timeZone: 'UTC' } {
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) {
    return { dateTime: iso.replace(/Z$/i, ''), timeZone: 'UTC' }
  }
  return {
    dateTime: parsed.toISOString().replace(/Z$/i, ''),
    timeZone: 'UTC',
  }
}

export function buildMicrosoftEventPayload(event: GoogleEventInput): Record<string, unknown> {
  const descriptionParts: string[] = []
  if (event.meeting_url) {
    descriptionParts.push(`Meeting URL: ${event.meeting_url}`)
  }
  if (event.description) descriptionParts.push(event.description)

  const payload: Record<string, unknown> = {
    subject: event.title,
    start: toGraphUtcDateTime(event.starts_at),
    end: toGraphUtcDateTime(event.ends_at),
  }
  if (descriptionParts.length > 0) {
    payload.body = {
      contentType: 'text',
      content: descriptionParts.join('\n\n'),
    }
  }
  if (event.location) {
    payload.location = {
      displayName: event.location,
    }
  }
  return payload
}

function eventsBaseUrl(calendarId: string): string {
  const trimmed = calendarId.trim()
  if (!trimmed || trimmed === 'primary' || trimmed === 'default') {
    return `${GRAPH_BASE_URL}/me/events`
  }
  return `${GRAPH_BASE_URL}/me/calendars/${encodeURIComponent(trimmed)}/events`
}

export function createLiveMicrosoftCalendarClient(
  blob: GoogleTokenBlob,
  options: {
    getEnv?: (key: string) => string | undefined
    onRotate?: (next: GoogleTokenBlob) => Promise<void>
    fetchImpl?: typeof fetch
  } = {},
): MicrosoftCalendarClient {
  const getEnv = options.getEnv ?? ((key) => Deno.env.get(key))
  const fetchImpl = options.fetchImpl ?? fetch

  async function api(
    method: string,
    url: string,
    body?: Record<string, unknown>,
  ): Promise<Response> {
    const access = await ensureMicrosoftAccessToken(blob, getEnv, fetchImpl, options.onRotate)
    return fetchImpl(url, {
      method,
      headers: {
        authorization: `Bearer ${access}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    })
  }

  return {
    async insertEvent(calendarId, event) {
      const res = await api(
        'POST',
        eventsBaseUrl(calendarId),
        buildMicrosoftEventPayload(event),
      )
      if (!res.ok) {
        throw new Error(`Microsoft Calendar insert failed (${res.status})`)
      }
      const data = await res.json() as { id?: string }
      if (!data.id) throw new Error('Microsoft Calendar insert returned no event id')
      return { id: data.id }
    },

    async patchEvent(calendarId, eventId, event) {
      const res = await api(
        'PATCH',
        `${eventsBaseUrl(calendarId)}/${encodeURIComponent(eventId)}`,
        buildMicrosoftEventPayload(event),
      )
      if (!res.ok) {
        throw new Error(`Microsoft Calendar patch failed (${res.status})`)
      }
      const data = await res.json().catch(() => ({})) as { id?: string }
      return { id: data.id ?? eventId }
    },

    async deleteEvent(calendarId, eventId) {
      const res = await api(
        'DELETE',
        `${eventsBaseUrl(calendarId)}/${encodeURIComponent(eventId)}`,
      )
      if (!res.ok && res.status !== 404 && res.status !== 410) {
        throw new Error(`Microsoft Calendar delete failed (${res.status})`)
      }
    },
  }
}

export function createStubMicrosoftCalendarClient(
  meetingIdForStub?: string,
): MicrosoftCalendarClient {
  return {
    insertEvent(_calendarId, _event) {
      const suffix = meetingIdForStub ?? crypto.randomUUID()
      return Promise.resolve({ id: `ms-stub-${suffix}` })
    },
    patchEvent(_calendarId, eventId, _event) {
      return Promise.resolve({ id: eventId })
    },
    deleteEvent() {
      return Promise.resolve()
    },
  }
}

export { isCalendarSyncStubMode }
