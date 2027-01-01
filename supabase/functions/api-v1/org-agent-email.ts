import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '../_shared/database.ts'
import {
  type ImapProbeOptions,
  ImapSyncError,
  isSyntheticImapHost,
  probeImap,
} from '../_shared/imap-inbound.ts'
import {
  isSyntheticSmtpHost,
  probeSmtp,
  type SmtpProbeOptions,
  SmtpSendError,
} from '../_shared/smtp-outbound.ts'
import {
  buildMailboxAuthUrl,
  exchangeMailboxAuthCode,
  isMailboxOAuthStubMode,
  type MailboxOAuthProvider,
  randomOAuthState,
  serializeMailboxTokenBlob,
} from '../_shared/mailbox-oauth.ts'
import { resolveOrgAgentEmailAuth } from '../_shared/org-agent-email-credentials.ts'
import { runAgentEmailSyncCycle } from '../_shared/agent-email-runner.ts'
import { payloadHasForbiddenSecretKey } from './integrations.ts'
import { ApiError, jsonBody, jsonResponse, parseLimit } from './http.ts'

type DatabaseClient = SupabaseClient<Database>
type MembershipRole = Database['public']['Tables']['memberships']['Row']['role']

const SECURITY = new Set(['tls', 'starttls', 'none'])

type SmtpProbeFn = (options: SmtpProbeOptions) => Promise<void>
type ImapProbeFn = (options: ImapProbeOptions) => Promise<void>

let smtpProbeFn: SmtpProbeFn = probeSmtp
let imapProbeFn: ImapProbeFn = probeImap

export function setAgentEmailProbesForTests(probes: {
  smtp?: SmtpProbeFn | null
  imap?: ImapProbeFn | null
}): void {
  if ('smtp' in probes) smtpProbeFn = probes.smtp ?? probeSmtp
  if ('imap' in probes) imapProbeFn = probes.imap ?? probeImap
}

export type OrgAgentEmailUpsertBody = {
  email_address: string
  display_name: string | null
  reply_to: string | null
  smtp_host: string
  smtp_port: number
  smtp_security: string
  smtp_username: string
  smtp_password: string | null
  inbound_enabled: boolean
  imap_host: string | null
  imap_port: number | null
  imap_security: string
  imap_username: string | null
  imap_password: string | null
  sync_interval_minutes: number
  inbound_instructions: string | null
}

function serviceRoleClient(): DatabaseClient {
  const url = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !key) {
    throw new ApiError(500, 'INTERNAL_ERROR', 'Service credentials are unavailable')
  }
  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

function assertCanManageAgentEmail(role: MembershipRole): void {
  if (role !== 'owner' && role !== 'admin') {
    throw new ApiError(403, 'FORBIDDEN', 'Only owners and admins can manage agent email')
  }
}

function databaseError(error: { code?: string; message?: string }, requestId: string): ApiError {
  const message = error.message?.toLowerCase() ?? ''
  if (error.code === '42501' || message.includes('forbidden')) {
    return new ApiError(403, 'FORBIDDEN', 'Agent email operation is forbidden')
  }
  if (
    error.code === 'P0002' || message.includes('not configured') || message.includes('not found')
  ) {
    return new ApiError(
      404,
      'NOT_FOUND',
      message.includes('oauth state')
        ? 'OAuth session not found — try connecting again.'
        : 'Agent email is not configured',
    )
  }
  if (error.code === 'P0001' || message.includes('expired')) {
    return new ApiError(410, 'CONFLICT', 'OAuth session expired — start sign-in again.')
  }
  if (error.code === '22023') {
    return new ApiError(422, 'VALIDATION_ERROR', error.message ?? 'Agent email validation failed')
  }
  console.error('Agent email operation failed', {
    request_id: requestId,
    code: error.code ?? 'unknown',
  })
  return new ApiError(500, 'INTERNAL_ERROR', 'The agent email operation failed')
}

function assertNoSecretEcho(payload: unknown): void {
  if (payloadHasForbiddenSecretKey(payload)) {
    throw new ApiError(
      500,
      'INTERNAL_ERROR',
      'Agent email response contained a forbidden secret field',
    )
  }
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function isHostname(value: string): boolean {
  return /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/.test(value)
}

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 320
}

export function validateOrgAgentEmailBody(
  body: Record<string, unknown>,
): OrgAgentEmailUpsertBody {
  const fields: Record<string, string> = {}
  const writable = new Set([
    'email_address',
    'display_name',
    'reply_to',
    'smtp_host',
    'smtp_port',
    'smtp_security',
    'smtp_username',
    'smtp_password',
    'inbound_enabled',
    'imap_host',
    'imap_port',
    'imap_security',
    'imap_username',
    'imap_password',
    'sync_interval_minutes',
    'inbound_instructions',
  ])

  for (const key of Object.keys(body)) {
    if (!writable.has(key)) fields[key] = 'Field is not writable'
  }

  const emailAddress = typeof body.email_address === 'string' ? body.email_address.trim() : ''
  if (!isEmail(emailAddress)) fields.email_address = 'Must be a valid email address'

  let displayName: string | null = null
  if ('display_name' in body) {
    if (body.display_name === null) displayName = null
    else if (typeof body.display_name === 'string') {
      displayName = body.display_name.trim() || null
      if (displayName && displayName.length > 120) {
        fields.display_name = 'Must be at most 120 characters'
      }
    } else {
      fields.display_name = 'Must be a string or null'
    }
  }

  let replyTo: string | null = null
  if ('reply_to' in body) {
    if (body.reply_to === null) replyTo = null
    else if (typeof body.reply_to === 'string') {
      const trimmed = body.reply_to.trim()
      if (trimmed.length > 0) {
        if (!isEmail(trimmed)) fields.reply_to = 'Must be a valid email address or null'
        else replyTo = trimmed.toLowerCase()
      }
    } else {
      fields.reply_to = 'Must be a string or null'
    }
  }

  const smtpHost = typeof body.smtp_host === 'string' ? body.smtp_host.trim() : ''
  if (!smtpHost || !isHostname(smtpHost)) fields.smtp_host = 'Must be a valid hostname'

  const smtpPort = typeof body.smtp_port === 'number' && Number.isInteger(body.smtp_port)
    ? body.smtp_port
    : NaN
  if (!(smtpPort >= 1 && smtpPort <= 65535)) fields.smtp_port = 'Must be an integer 1–65535'

  const smtpSecurity = typeof body.smtp_security === 'string' ? body.smtp_security : 'tls'
  if (!SECURITY.has(smtpSecurity)) fields.smtp_security = 'Must be tls, starttls, or none'

  const smtpUsername = typeof body.smtp_username === 'string' ? body.smtp_username.trim() : ''
  if (!smtpUsername || smtpUsername.length > 320) {
    fields.smtp_username = 'Must be 1–320 characters'
  } else if (hasControlChars(smtpUsername)) {
    fields.smtp_username = 'Must not contain control characters'
  }

  let smtpPassword: string | null = null
  if ('smtp_password' in body) {
    if (body.smtp_password === null || body.smtp_password === undefined) {
      smtpPassword = null
    } else if (typeof body.smtp_password === 'string') {
      if (body.smtp_password.length === 0) {
        fields.smtp_password = 'Password cannot be empty; omit to keep existing'
      } else if (body.smtp_password.length > 512) {
        fields.smtp_password = 'Must be at most 512 characters'
      } else if (hasControlChars(body.smtp_password)) {
        fields.smtp_password = 'Must not contain control characters'
      } else {
        smtpPassword = body.smtp_password
      }
    } else {
      fields.smtp_password = 'Must be a string'
    }
  }

  let inboundEnabled = false
  if ('inbound_enabled' in body) {
    if (typeof body.inbound_enabled === 'boolean') inboundEnabled = body.inbound_enabled
    else fields.inbound_enabled = 'Must be a boolean'
  }

  let imapHost: string | null = null
  if ('imap_host' in body && body.imap_host != null) {
    if (typeof body.imap_host !== 'string') fields.imap_host = 'Must be a valid hostname'
    else if (body.imap_host.trim()) {
      const h = body.imap_host.trim()
      if (!isHostname(h)) fields.imap_host = 'Must be a valid hostname'
      else imapHost = h
    }
  }

  let imapPort: number | null = null
  if ('imap_port' in body && body.imap_port != null) {
    if (typeof body.imap_port === 'number' && Number.isInteger(body.imap_port)) {
      if (body.imap_port >= 1 && body.imap_port <= 65535) imapPort = body.imap_port
      else fields.imap_port = 'Must be an integer 1–65535'
    } else {
      fields.imap_port = 'Must be an integer 1–65535'
    }
  }

  const imapSecurity = typeof body.imap_security === 'string' ? body.imap_security : 'tls'
  if (!SECURITY.has(imapSecurity)) fields.imap_security = 'Must be tls, starttls, or none'

  let imapUsername: string | null = null
  if ('imap_username' in body && body.imap_username != null) {
    if (typeof body.imap_username !== 'string') fields.imap_username = 'Must be a string'
    else if (body.imap_username.trim()) {
      const u = body.imap_username.trim()
      if (u.length > 320) fields.imap_username = 'Must be at most 320 characters'
      else if (hasControlChars(u)) fields.imap_username = 'Must not contain control characters'
      else imapUsername = u
    }
  }

  let imapPassword: string | null = null
  if ('imap_password' in body) {
    if (body.imap_password === null || body.imap_password === undefined) {
      imapPassword = null
    } else if (typeof body.imap_password === 'string') {
      if (body.imap_password.length === 0) {
        imapPassword = null
      } else if (body.imap_password.length > 512) {
        fields.imap_password = 'Must be at most 512 characters'
      } else if (hasControlChars(body.imap_password)) {
        fields.imap_password = 'Must not contain control characters'
      } else {
        imapPassword = body.imap_password
      }
    } else {
      fields.imap_password = 'Must be a string'
    }
  }

  if (inboundEnabled) {
    if (!imapHost) fields.imap_host = 'IMAP host is required when inbound reactions are enabled'
    if (imapPort == null) {
      fields.imap_port = 'IMAP port is required when inbound reactions are enabled'
    }
  }

  let syncIntervalMinutes = 5
  if ('sync_interval_minutes' in body && body.sync_interval_minutes != null) {
    if (
      typeof body.sync_interval_minutes === 'number' &&
      Number.isInteger(body.sync_interval_minutes) &&
      body.sync_interval_minutes >= 1 &&
      body.sync_interval_minutes <= 60
    ) {
      syncIntervalMinutes = body.sync_interval_minutes
    } else {
      fields.sync_interval_minutes = 'Must be an integer between 1 and 60'
    }
  }

  let inboundInstructions: string | null = null
  if ('inbound_instructions' in body) {
    if (body.inbound_instructions === null) inboundInstructions = null
    else if (typeof body.inbound_instructions === 'string') {
      const trimmed = body.inbound_instructions.trim()
      if (trimmed.length > 2000) {
        fields.inbound_instructions = 'Must be at most 2000 characters'
      } else {
        inboundInstructions = trimmed || null
      }
    } else {
      fields.inbound_instructions = 'Must be a string or null'
    }
  }

  if (Object.keys(fields).length > 0) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Agent email validation failed', fields)
  }

  return {
    email_address: emailAddress.toLowerCase(),
    display_name: displayName,
    reply_to: replyTo,
    smtp_host: smtpHost,
    smtp_port: smtpPort,
    smtp_security: smtpSecurity,
    smtp_username: smtpUsername,
    smtp_password: smtpPassword,
    inbound_enabled: inboundEnabled,
    imap_host: imapHost,
    imap_port: imapPort,
    imap_security: imapSecurity,
    imap_username: imapUsername,
    imap_password: imapPassword,
    sync_interval_minutes: syncIntervalMinutes,
    inbound_instructions: inboundInstructions,
  }
}

function parseAgentOAuthProvider(raw: unknown): MailboxOAuthProvider {
  if (raw === 'microsoft' || raw === 'google') return raw
  throw new ApiError(422, 'VALIDATION_ERROR', 'OAuth provider must be microsoft or google', {
    provider: 'Must be microsoft or google',
  })
}

function agentOAuthHosts(provider: MailboxOAuthProvider): {
  smtp_host: string
  smtp_port: number
  smtp_security: 'tls' | 'starttls'
  imap_host: string
  imap_port: number
  imap_security: 'tls' | 'starttls'
} {
  if (provider === 'microsoft') {
    return {
      smtp_host: 'smtp.office365.com',
      smtp_port: 587,
      smtp_security: 'starttls',
      imap_host: 'outlook.office365.com',
      imap_port: 993,
      imap_security: 'tls',
    }
  }
  return {
    smtp_host: 'smtp.gmail.com',
    smtp_port: 465,
    smtp_security: 'tls',
    imap_host: 'imap.gmail.com',
    imap_port: 993,
    imap_security: 'tls',
  }
}

export const AGENT_EMAIL_OAUTH_STATE_PREFIX = 'agent_'

async function oauthStart(
  db: DatabaseClient,
  orgId: string,
  requestId: string,
  req: Request,
): Promise<Response> {
  const url = new URL(req.url)
  let providerRaw: unknown = url.searchParams.get('provider')
  if (!providerRaw && req.method === 'POST') {
    try {
      const body = await req.json() as Record<string, unknown>
      providerRaw = body.provider
    } catch {
      // ignore empty body
    }
  }
  const provider = parseAgentOAuthProvider(providerRaw)
  const state = `${AGENT_EMAIL_OAUTH_STATE_PREFIX}${randomOAuthState()}`

  const { error } = await db.rpc('create_org_agent_email_oauth_state', {
    p_org_id: orgId,
    p_state: state,
    p_provider: provider,
    p_ttl_seconds: 600,
  })
  if (error) throw databaseError(error, requestId)

  if (isMailboxOAuthStubMode()) {
    const configured = provider === 'microsoft'
      ? Deno.env.get('MICROSOFT_MAILBOX_REDIRECT_URI')?.trim()
      : Deno.env.get('GOOGLE_MAILBOX_REDIRECT_URI')?.trim()
    const redirectBase = configured && configured.length > 0
      ? configured
      : `${url.origin}/settings/mailbox-oauth/callback`
    const stubUrl = new URL(redirectBase)
    stubUrl.searchParams.set('code', 'stub')
    stubUrl.searchParams.set('state', state)
    stubUrl.searchParams.set('provider', provider)
    return jsonResponse(
      { data: { url: stubUrl.toString(), state, provider } },
      200,
      requestId,
    )
  }

  try {
    const authorizeUrl = buildMailboxAuthUrl({ provider, state })
    return jsonResponse(
      { data: { url: authorizeUrl, state, provider } },
      200,
      requestId,
    )
  } catch (err) {
    console.error('Agent email OAuth start failed', {
      request_id: requestId,
      provider,
      message: err instanceof Error ? err.message : 'unknown',
    })
    throw new ApiError(
      503,
      'INTERNAL_ERROR',
      `${
        provider === 'microsoft' ? 'Microsoft' : 'Google'
      } mailbox OAuth is not configured on this environment. Set ${
        provider === 'microsoft'
          ? 'MICROSOFT_MAILBOX_CLIENT_ID, MICROSOFT_MAILBOX_CLIENT_SECRET, and MICROSOFT_MAILBOX_REDIRECT_URI'
          : 'GOOGLE_MAILBOX_CLIENT_ID, GOOGLE_MAILBOX_CLIENT_SECRET, and GOOGLE_MAILBOX_REDIRECT_URI'
      } on your Edge Functions service.`,
    )
  }
}

async function oauthCallback(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  requestId: string,
): Promise<Response> {
  const url = new URL(req.url)
  let code: string | null = url.searchParams.get('code')
  let state: string | null = url.searchParams.get('state')
  if (req.method === 'POST') {
    try {
      const body = await req.json() as Record<string, unknown>
      if (typeof body.code === 'string') code = body.code
      if (typeof body.state === 'string') state = body.state
    } catch {
      // keep query params
    }
  }
  const cleanCode = code?.trim() ?? ''
  const cleanState = state?.trim() ?? ''
  if (!cleanCode || !cleanState) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'OAuth code and state are required')
  }

  const { data: consumed, error: consumeError } = await db.rpc(
    'consume_org_agent_email_oauth_state',
    {
      p_org_id: orgId,
      p_state: cleanState,
    },
  )
  if (consumeError) throw databaseError(consumeError, requestId)
  const provider = parseAgentOAuthProvider(
    (consumed as { provider?: string } | null)?.provider ?? null,
  )

  let tokenBlob: string
  let accountEmail: string
  if (isMailboxOAuthStubMode() && cleanCode === 'stub') {
    accountEmail = provider === 'microsoft'
      ? 'agent-stub@outlook.example.test'
      : 'agent-stub@gmail.example.test'
    tokenBlob = serializeMailboxTokenBlob({
      stub: true,
      refresh_token: 'stub-refresh',
      access_token: 'stub-access',
      account_email: accountEmail,
    })
  } else {
    try {
      const exchanged = await exchangeMailboxAuthCode(provider, cleanCode)
      tokenBlob = serializeMailboxTokenBlob(exchanged)
      accountEmail = exchanged.account_email
    } catch (err) {
      console.error('Agent email OAuth exchange failed', {
        request_id: requestId,
        provider,
        message: err instanceof Error ? err.message : 'unknown',
      })
      throw new ApiError(502, 'INTERNAL_ERROR', 'Agent email OAuth token exchange failed')
    }
  }

  const hosts = agentOAuthHosts(provider)
  const { data, error } = await db.rpc('upsert_org_agent_email_oauth', {
    p_org_id: orgId,
    p_provider: provider,
    p_token_blob: tokenBlob,
    p_email_address: accountEmail,
    p_display_name: null,
    p_smtp_host: hosts.smtp_host,
    p_smtp_port: hosts.smtp_port,
    p_smtp_security: hosts.smtp_security,
    p_imap_host: hosts.imap_host,
    p_imap_port: hosts.imap_port,
    p_imap_security: hosts.imap_security,
    p_username: accountEmail,
  })
  if (error) throw databaseError(error, requestId)
  assertNoSecretEcho(data)
  return jsonResponse({ data }, 200, requestId)
}

export async function handleOrgAgentEmail(
  req: Request,
  db: DatabaseClient,
  path: string,
  orgId: string,
  role: MembershipRole,
  requestId: string,
): Promise<Response> {
  if (path === '/api/v1/organisation/agent-email') {
    if (req.method === 'GET') {
      const { data, error } = await db.rpc('get_org_agent_email_account', {
        p_org_id: orgId,
      })
      if (error) throw databaseError(error, requestId)
      assertNoSecretEcho(data)
      return jsonResponse({ data: data ?? null }, 200, requestId)
    }

    if (req.method === 'PUT') {
      assertCanManageAgentEmail(role)
      const validated = validateOrgAgentEmailBody(await jsonBody(req))
      const { data, error } = await db.rpc('upsert_org_agent_email_account', {
        p_org_id: orgId,
        p_email_address: validated.email_address,
        p_display_name: validated.display_name,
        p_reply_to: validated.reply_to,
        p_smtp_host: validated.smtp_host,
        p_smtp_port: validated.smtp_port,
        p_smtp_security: validated.smtp_security,
        p_smtp_username: validated.smtp_username,
        p_smtp_password: validated.smtp_password,
        p_inbound_enabled: validated.inbound_enabled,
        p_imap_host: validated.imap_host,
        p_imap_port: validated.imap_port,
        p_imap_security: validated.imap_security,
        p_imap_username: validated.imap_username,
        p_imap_password: validated.imap_password,
        p_sync_interval_minutes: validated.sync_interval_minutes,
        p_inbound_instructions: validated.inbound_instructions,
      })
      if (error) throw databaseError(error, requestId)
      assertNoSecretEcho(data)
      return jsonResponse({ data }, 200, requestId)
    }

    if (req.method === 'DELETE') {
      assertCanManageAgentEmail(role)
      const { data, error } = await db.rpc('delete_org_agent_email_account', {
        p_org_id: orgId,
      })
      if (error) throw databaseError(error, requestId)
      return jsonResponse({ data }, 200, requestId)
    }

    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for agent email')
  }

  if (path === '/api/v1/organisation/agent-email/oauth/start') {
    if (req.method !== 'GET' && req.method !== 'POST') {
      throw new ApiError(
        405,
        'METHOD_NOT_ALLOWED',
        'Method not allowed for agent email OAuth start',
      )
    }
    assertCanManageAgentEmail(role)
    return await oauthStart(db, orgId, requestId, req)
  }

  if (path === '/api/v1/organisation/agent-email/oauth/callback') {
    if (req.method !== 'POST') {
      throw new ApiError(
        405,
        'METHOD_NOT_ALLOWED',
        'Method not allowed for agent email OAuth callback',
      )
    }
    assertCanManageAgentEmail(role)
    return await oauthCallback(req, db, orgId, requestId)
  }

  if (path === '/api/v1/organisation/agent-email/test') {
    if (req.method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for agent email test')
    }
    assertCanManageAgentEmail(role)

    const service = serviceRoleClient()
    const resolved = await resolveOrgAgentEmailAuth(service, orgId)
    if (!resolved) {
      throw new ApiError(
        404,
        'NOT_FOUND',
        'Agent email is not configured or credentials are missing',
      )
    }
    const { creds, smtpAuth, imapAuth } = resolved

    let smtpOk = false
    let imapOk: boolean | null = creds.inbound_enabled ? false : null
    let errorCode: string | null = null
    let errorMessage: string | null = null

    try {
      if (!isSyntheticSmtpHost(creds.smtp_host)) {
        await smtpProbeFn({
          host: creds.smtp_host,
          port: creds.smtp_port,
          security: creds.smtp_security,
          auth: smtpAuth,
        })
      }
      smtpOk = true
    } catch (err) {
      errorCode = err instanceof SmtpSendError ? err.code : 'smtp_test_failed'
      if (err instanceof SmtpSendError && err.code === 'smtp_auth_disabled') {
        errorMessage =
          'Authenticated SMTP is disabled for this Microsoft 365 mailbox. Enable it in M365 Admin → Users → Mail → Manage email apps → Authenticated SMTP.'
      } else {
        errorMessage = err instanceof Error ? err.message : 'SMTP connection test failed'
      }
    }

    if (smtpOk && creds.inbound_enabled) {
      if (!creds.imap_host || !creds.imap_port || !imapAuth) {
        errorCode = 'imap_not_configured'
        errorMessage = 'IMAP host, port, and credentials are required for inbound reactions'
      } else {
        try {
          if (!isSyntheticImapHost(creds.imap_host)) {
            await imapProbeFn({
              host: creds.imap_host,
              port: creds.imap_port,
              security: creds.imap_security,
              auth: imapAuth,
            })
          }
          imapOk = true
        } catch (err) {
          errorCode = err instanceof ImapSyncError ? err.code : 'imap_test_failed'
          errorMessage = err instanceof Error ? err.message : 'IMAP connection test failed'
        }
      }
    }

    const ok = smtpOk && (imapOk === null || imapOk === true)
    const { data: updated, error: recordError } = await db.rpc('record_org_agent_email_test', {
      p_org_id: orgId,
      p_ok: ok,
      p_error_code: errorCode,
      p_error_message: errorMessage,
    })
    if (recordError) throw databaseError(recordError, requestId)
    assertNoSecretEcho(updated)

    return jsonResponse(
      {
        data: {
          ok,
          smtp_ok: smtpOk,
          imap_ok: imapOk,
          error_code: errorCode,
          message: ok
            ? creds.inbound_enabled
              ? 'SMTP and IMAP connections verified.'
              : 'SMTP connection verified.'
            : (errorMessage ?? 'Connection test failed.'),
          account: updated,
        },
      },
      200,
      requestId,
    )
  }

  if (path === '/api/v1/organisation/agent-email/sync') {
    if (req.method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for agent email sync')
    }
    assertCanManageAgentEmail(role)

    const { data: acct, error } = await db.rpc('get_org_agent_email_account', {
      p_org_id: orgId,
    })
    if (error) throw databaseError(error, requestId)
    if (!acct || typeof acct !== 'object') {
      throw new ApiError(404, 'NOT_FOUND', 'Agent email is not configured')
    }
    const rec = acct as Record<string, unknown>
    if (rec.inbound_enabled !== true) {
      throw new ApiError(409, 'CONFLICT', 'Inbound email reactions are not enabled')
    }

    const result = await runAgentEmailSyncCycle(
      String(rec.id),
      `manual-${requestId}`,
    )
    return jsonResponse({ data: result }, 200, requestId)
  }

  if (path === '/api/v1/organisation/agent-email/runs') {
    if (req.method !== 'GET') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for agent email runs')
    }
    assertCanManageAgentEmail(role)
    const url = new URL(req.url)
    const limit = parseLimit(url.searchParams.get('limit'), { fallback: 25, max: 100 })
    const { data, error } = await db.rpc('list_org_agent_email_runs', {
      p_org_id: orgId,
      p_limit: limit,
    })
    if (error) throw databaseError(error, requestId)
    assertNoSecretEcho(data)
    return jsonResponse({ data: Array.isArray(data) ? data : [] }, 200, requestId)
  }

  throw new ApiError(404, 'NOT_FOUND', 'Route not found')
}
