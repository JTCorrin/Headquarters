import type { SupabaseClient } from '@supabase/supabase-js'
import type { SmtpSecurity } from './smtp-outbound.ts'

export type OrgInvoiceEmailCredentialRow = {
  id: string
  from_address: string
  from_name: string | null
  reply_to: string | null
  smtp_host: string
  smtp_port: number
  smtp_security: SmtpSecurity
  username: string
  password: string | null
  status: 'pending' | 'active' | 'error' | 'disabled'
  subject_template: string
  body_template: string
  copy_enabled: boolean
  copy_recipients: string[]
  copy_subject_template: string
  copy_body_template: string
}

const DEFAULT_COPY_SUBJECT = 'Copy: Invoice {{invoice_number}} for {{client_name}} ({{org_name}})'
const DEFAULT_COPY_BODY =
  'Hello,\n\nA copy of invoice {{invoice_number}} sent to {{client_name}} is attached for your records.\n\nIssue date: {{issue_on}}\nDue date: {{due_on}}\nTotal: {{total}}\n\nSent automatically by {{org_name}}.'

function parseStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const cleaned = item.trim().toLowerCase()
    if (!cleaned || seen.has(cleaned)) continue
    seen.add(cleaned)
    out.push(cleaned)
  }
  return out
}

function asCredentialRow(raw: unknown): OrgInvoiceEmailCredentialRow | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const securityRaw = String(row.smtp_security ?? 'tls')
  const smtpSecurity: SmtpSecurity = securityRaw === 'starttls' || securityRaw === 'none'
    ? securityRaw
    : 'tls'
  const statusRaw = String(row.status ?? 'pending')
  const status = statusRaw === 'active' || statusRaw === 'error' || statusRaw === 'disabled'
    ? statusRaw
    : 'pending'
  return {
    id: String(row.id ?? ''),
    from_address: String(row.from_address ?? ''),
    from_name: typeof row.from_name === 'string' ? row.from_name : null,
    reply_to: typeof row.reply_to === 'string' ? row.reply_to : null,
    smtp_host: String(row.smtp_host ?? ''),
    smtp_port: Number(row.smtp_port ?? 587),
    smtp_security: smtpSecurity,
    username: String(row.username ?? ''),
    password: typeof row.password === 'string' ? row.password : null,
    status,
    subject_template: String(row.subject_template ?? ''),
    body_template: String(row.body_template ?? ''),
    copy_enabled: row.copy_enabled === true,
    copy_recipients: parseStringArray(row.copy_recipients),
    copy_subject_template:
      typeof row.copy_subject_template === 'string' && row.copy_subject_template.trim().length > 0
        ? row.copy_subject_template
        : DEFAULT_COPY_SUBJECT,
    copy_body_template:
      typeof row.copy_body_template === 'string' && row.copy_body_template.length > 0
        ? row.copy_body_template
        : DEFAULT_COPY_BODY,
  }
}

export async function readOrgInvoiceEmailCredentials(
  service: SupabaseClient,
  orgId: string,
): Promise<OrgInvoiceEmailCredentialRow | null> {
  const { data, error } = await service.rpc('read_org_invoice_email_credentials', {
    p_org_id: orgId,
  })
  if (error) throw error
  return asCredentialRow(data)
}
