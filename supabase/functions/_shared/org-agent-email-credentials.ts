import type { SupabaseClient } from '@supabase/supabase-js'
import type { ImapAuth, ImapSecurity } from './imap-inbound.ts'
import {
  ensureMailboxAccessToken,
  type MailboxOAuthProvider,
  parseMailboxTokenBlob,
  serializeMailboxTokenBlob,
} from './mailbox-oauth.ts'
import type { SmtpAuth, SmtpSecurity } from './smtp-outbound.ts'

export type OrgAgentEmailCredentialRow = {
  id: string
  org_id: string
  email_address: string
  display_name: string | null
  reply_to: string | null
  auth_mode: 'password' | 'oauth'
  oauth_provider: MailboxOAuthProvider | null
  token_blob: string | null
  smtp_host: string
  smtp_port: number
  smtp_security: SmtpSecurity
  smtp_username: string
  smtp_password: string | null
  inbound_enabled: boolean
  imap_host: string | null
  imap_port: number | null
  imap_security: ImapSecurity
  imap_username: string
  imap_password: string | null
  sync_interval_minutes: number
  inbound_instructions: string | null
  status: 'pending' | 'active' | 'error' | 'disabled'
}

export type ResolvedOrgAgentEmailAuth = {
  creds: OrgAgentEmailCredentialRow
  smtpAuth: SmtpAuth
  imapAuth: ImapAuth | null
}

function parseSecurity(raw: unknown): SmtpSecurity {
  const value = String(raw ?? 'tls')
  return value === 'starttls' || value === 'none' ? value : 'tls'
}

function asCredentialRow(raw: unknown): OrgAgentEmailCredentialRow | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const statusRaw = String(row.status ?? 'pending')
  const status = statusRaw === 'active' || statusRaw === 'error' || statusRaw === 'disabled'
    ? statusRaw
    : 'pending'
  const authMode = row.auth_mode === 'oauth' ? 'oauth' : 'password'
  const oauthProvider: MailboxOAuthProvider | null =
    row.oauth_provider === 'microsoft' || row.oauth_provider === 'google'
      ? row.oauth_provider
      : null
  const smtpUsername = String(row.smtp_username ?? '')
  return {
    id: String(row.id ?? ''),
    org_id: String(row.org_id ?? ''),
    email_address: String(row.email_address ?? ''),
    display_name: typeof row.display_name === 'string' && row.display_name.trim()
      ? row.display_name.trim()
      : null,
    reply_to: typeof row.reply_to === 'string' && row.reply_to.trim()
      ? row.reply_to.trim()
      : null,
    auth_mode: authMode,
    oauth_provider: oauthProvider,
    token_blob: typeof row.token_blob === 'string' ? row.token_blob : null,
    smtp_host: String(row.smtp_host ?? ''),
    smtp_port: Number(row.smtp_port ?? 465),
    smtp_security: parseSecurity(row.smtp_security),
    smtp_username: smtpUsername,
    smtp_password: typeof row.smtp_password === 'string' ? row.smtp_password : null,
    inbound_enabled: row.inbound_enabled === true,
    imap_host: typeof row.imap_host === 'string' && row.imap_host.trim()
      ? row.imap_host.trim()
      : null,
    imap_port: typeof row.imap_port === 'number' && Number.isInteger(row.imap_port)
      ? row.imap_port
      : null,
    imap_security: parseSecurity(row.imap_security),
    imap_username: typeof row.imap_username === 'string' && row.imap_username.trim()
      ? row.imap_username.trim()
      : smtpUsername,
    imap_password: typeof row.imap_password === 'string' ? row.imap_password : null,
    sync_interval_minutes: Number(row.sync_interval_minutes ?? 5),
    inbound_instructions:
      typeof row.inbound_instructions === 'string' && row.inbound_instructions.trim()
        ? row.inbound_instructions.trim()
        : null,
    status,
  }
}

export function formatAgentFromHeader(acct: {
  email_address: string
  display_name: string | null
}): string {
  const email = acct.email_address.trim()
  const name = acct.display_name?.replace(/["\r\n<>]/g, ' ').trim()
  if (name) return `"${name}" <${email}>`
  return email
}

export async function readOrgAgentEmailCredentials(
  service: SupabaseClient,
  orgId: string,
): Promise<OrgAgentEmailCredentialRow | null> {
  const { data, error } = await service.rpc('read_org_agent_email_credentials', {
    p_org_id: orgId,
  })
  if (error) throw error
  return asCredentialRow(data)
}

/**
 * Resolves live SMTP and IMAP auth objects (password or auto-refreshed OAuth XOAUTH2)
 * for an organisation's Agent Email account.
 */
export async function resolveOrgAgentEmailAuth(
  service: SupabaseClient,
  orgId: string,
  preloaded?: OrgAgentEmailCredentialRow | null,
): Promise<ResolvedOrgAgentEmailAuth | null> {
  const creds = preloaded === undefined
    ? await readOrgAgentEmailCredentials(service, orgId)
    : preloaded
  if (!creds) return null

  const smtpUsername = (creds.smtp_username || creds.email_address).trim()
  const imapUsername = (creds.imap_username || smtpUsername).trim()
  if (!smtpUsername) return null

  if (creds.auth_mode === 'oauth') {
    const provider = creds.oauth_provider
    if (!provider || !creds.token_blob) return null
    const blob = parseMailboxTokenBlob(creds.token_blob)
    const ensured = await ensureMailboxAccessToken(provider, blob)
    if (ensured.refreshed) {
      await service.rpc('update_org_agent_email_oauth_token_blob', {
        p_org_id: orgId,
        p_token_blob: serializeMailboxTokenBlob(ensured.blob),
      })
    }
    return {
      creds,
      smtpAuth: {
        type: 'xoauth2',
        username: smtpUsername,
        accessToken: ensured.accessToken,
      },
      imapAuth: {
        type: 'xoauth2',
        username: imapUsername,
        accessToken: ensured.accessToken,
      },
    }
  }

  if (!creds.smtp_password) return null
  return {
    creds,
    smtpAuth: {
      type: 'password',
      username: smtpUsername,
      password: creds.smtp_password,
    },
    imapAuth: creds.imap_password
      ? {
        type: 'password',
        username: imapUsername,
        password: creds.imap_password,
      }
      : null,
  }
}
