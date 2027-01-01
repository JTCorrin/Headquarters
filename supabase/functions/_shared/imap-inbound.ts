/**
 * Bounded IMAP inbound fetch for mailbox sync.
 * Supports tls / starttls / none. Body truncated to maxBodyBytes; attachments not fetched.
 * Connect / command / overall deadlines map to error code `timeout` (not imap_connection_failed).
 */

import { buildXoauth2SaslString } from './mailbox-oauth.ts'

export type ImapSecurity = 'tls' | 'starttls' | 'none'

/** Defaults — Edge sync/probe should finish or fail honestly before platform kill. */
export const IMAP_CONNECT_TIMEOUT_MS = 10_000
export const IMAP_COMMAND_TIMEOUT_MS = 30_000
/** Upper bound for a single server literal; protects the isolate from hostile servers. */
const IMAP_MAX_LITERAL_BYTES = 64 * 1024 * 1024
export const IMAP_PROBE_TIMEOUT_MS = 15_000
export const IMAP_SYNC_OVERALL_TIMEOUT_MS = 90_000

export type ImapTimeoutOptions = {
  connectTimeoutMs?: number
  commandTimeoutMs?: number
  overallTimeoutMs?: number
}

export type ImapAuth =
  | { type: 'password'; username: string; password: string }
  | { type: 'xoauth2'; username: string; accessToken: string }

export type MailboxSyncCursor = {
  uidvalidity: number | null
  highUid: number | null
  lowUid: number | null
  catchupComplete: boolean
}

export type MailboxAttachmentMeta = {
  filename: string
  content_type: string
  size?: number
  content_id?: string | null
  inline?: boolean
}

export type DecodedMimeBody = {
  text: string
  html: string | null
  attachments: MailboxAttachmentMeta[]
}

export type ImapFetchOptions = {
  host: string
  port: number
  security: ImapSecurity
  /** @deprecated Prefer `auth`. Kept for password-only callers. */
  username?: string
  /** @deprecated Prefer `auth`. Kept for password-only callers. */
  password?: string
  auth?: ImapAuth
  lookbackDays: number
  maxMessages: number
  maxBodyBytes: number
  /** Agent mailbox only processes messages after the initial baseline. */
  newOnly?: boolean
  /** Target one historical message without changing a sync cursor. */
  messageId?: string
  cursor?: MailboxSyncCursor
  onProgress?: (event: {
    message: InboundImapMessage
    cursor: MailboxSyncCursor
    uidvalidity: number
    mode: 'first' | 'newer' | 'older'
  }) => Promise<void>
} & ImapTimeoutOptions

export type ImapInboxSyncResult = {
  messages: InboundImapMessage[]
  cursor: MailboxSyncCursor
  timedOut: boolean
  uidvalidity: number
}

export type ImapProbeOptions = {
  host: string
  port: number
  security: ImapSecurity
  /** @deprecated Prefer `auth`. Kept for password-only callers. */
  username?: string
  /** @deprecated Prefer `auth`. Kept for password-only callers. */
  password?: string
  auth?: ImapAuth
} & ImapTimeoutOptions

export type InboundImapMessage = {
  provider_message_id: string
  provider_thread_id: string | null
  from_address: string
  from_name: string | null
  to_addresses: Array<{ email: string; name: string | null }>
  cc_addresses: Array<{ email: string; name: string | null }>
  subject: string
  body_text: string
  body_html: string | null
  preview_text: string
  received_at: string
  body_truncated: boolean
  imap_uid: number | null
  attachments: MailboxAttachmentMeta[]
  auto_submitted?: string | null
  precedence?: string | null
  list_id?: string | null
}

export class ImapSyncError extends Error {
  readonly code: string
  readonly authFailed: boolean
  /** Sync pipeline step hint for API clients (connect/login/select/search/fetch/…). */
  readonly step: string | null

  constructor(
    code: string,
    message: string,
    authFailed = false,
    step: string | null = null,
  ) {
    super(message)
    this.name = 'ImapSyncError'
    this.code = code
    this.authFailed = authFailed
    this.step = step
  }
}

/**
 * Max UIDs per UID FETCH command (keeps each command under the command deadline).
 * Capped at 5 so Outlook/Mailcow FETCH literals stay framed while cutting round-trips.
 */
export const IMAP_FETCH_BATCH_SIZE = 5

/** Split UIDs into batches of 1–5 (default {@link IMAP_FETCH_BATCH_SIZE}). */
export function chunkUids(
  uids: number[],
  batchSize = IMAP_FETCH_BATCH_SIZE,
): number[][] {
  const size = Math.max(1, Math.min(5, Math.floor(batchSize)))
  const batches: number[][] = []
  for (let i = 0; i < uids.length; i += size) {
    batches.push(uids.slice(i, i + size))
  }
  return batches
}

export function isSyntheticImapHost(host: string): boolean {
  const h = host.trim().toLowerCase()
  return h === 'imap.example.test' || h.endsWith('.example.test')
}

/** DNS resolver seam for SSRF host checks (inject in tests). */
export type OutboundDnsResolveFn = (
  hostname: string,
  recordType: 'A' | 'AAAA',
) => Promise<string[]>

const BLOCKED_OUTBOUND_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  'host.docker.internal',
  'kubernetes.default',
  'kubernetes.default.svc',
  'kubernetes.default.svc.cluster.local',
])

function normalizeHostname(host: string): string {
  return host.trim().toLowerCase().replace(/\.+$/, '')
}

function stripIpBrackets(ip: string): string {
  const t = ip.trim().toLowerCase()
  if (t.startsWith('[') && t.endsWith(']')) return t.slice(1, -1)
  return t
}

function parseIpv4(ip: string): number[] | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  const octets: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const n = Number(part)
    if (!Number.isInteger(n) || n < 0 || n > 255) return null
    octets.push(n)
  }
  return octets
}

function ipv4ToInt(octets: number[]): number {
  return ((octets[0]! << 24) >>> 0) + (octets[1]! << 16) + (octets[2]! << 8) +
    octets[3]!
}

function inIpv4Cidr(octets: number[], base: number[], prefix: number): boolean {
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
  return (ipv4ToInt(octets) & mask) === (ipv4ToInt(base) & mask)
}

/** True for private, loopback, link-local, CGNAT, and cloud metadata ranges. */
export function isBlockedOutboundIp(ip: string): boolean {
  const raw = stripIpBrackets(ip)
  if (!raw) return true

  const v4 = parseIpv4(raw)
  if (v4) {
    return (
      inIpv4Cidr(v4, [0, 0, 0, 0], 8) || // "this" network
      inIpv4Cidr(v4, [10, 0, 0, 0], 8) ||
      inIpv4Cidr(v4, [127, 0, 0, 0], 8) ||
      inIpv4Cidr(v4, [169, 254, 0, 0], 16) || // link-local + metadata
      inIpv4Cidr(v4, [172, 16, 0, 0], 12) ||
      inIpv4Cidr(v4, [192, 168, 0, 0], 16) ||
      inIpv4Cidr(v4, [100, 64, 0, 0], 10) || // CGNAT
      inIpv4Cidr(v4, [192, 0, 0, 0], 24) || // IETF protocol assignments
      inIpv4Cidr(v4, [198, 18, 0, 0], 15) || // benchmarking
      inIpv4Cidr(v4, [224, 0, 0, 0], 3) // multicast, reserved, broadcast
    )
  }

  // IPv4-mapped IPv6 (::ffff:a.b.c.d)
  const mapped = raw.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i)
  if (mapped?.[1]) return isBlockedOutboundIp(mapped[1])

  // Compressed / expanded IPv6 — normalize via URL parser when available.
  let v6 = raw
  if (!v6.includes(':')) return false
  try {
    // Deno may keep brackets on IPv6 hostnames from URL().
    const parsed = new URL(`http://[${stripIpBrackets(v6)}]/`)
    v6 = stripIpBrackets(parsed.hostname)
  } catch {
    // Keep raw; still apply prefix checks below on common forms.
  }

  if (v6 === '::1' || v6 === '0:0:0:0:0:0:0:1') return true
  if (v6 === '::' || v6 === '0:0:0:0:0:0:0:0') return true

  // Unique local fc00::/7, link-local fe80::/10, multicast ff00::/8
  const head = v6.split(':')[0] ?? ''
  if (/^f[cd]/i.test(head)) return true
  if (/^fe[89ab]/i.test(head)) return true
  if (/^ff/i.test(head) && head.length === 4) return true

  const hextets = expandIpv6(v6)
  if (!hextets) return true
  const embeddedV4 = (hi: number, lo: number) =>
    isBlockedOutboundIp(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`)
  // IPv4-compatible ::/96 (deprecated) and IPv4-mapped ::ffff:0:0/96 in hex form.
  if (hextets.slice(0, 5).every((h) => h === 0)) {
    if (hextets[5] === 0) return true
    if (hextets[5] === 0xffff) return embeddedV4(hextets[6]!, hextets[7]!)
  }
  // NAT64 64:ff9b::/96 and 6to4 2002::/16 embed an IPv4 destination.
  if (
    hextets[0] === 0x64 && hextets[1] === 0xff9b &&
    hextets.slice(2, 6).every((h) => h === 0)
  ) {
    return embeddedV4(hextets[6]!, hextets[7]!)
  }
  if (hextets[0] === 0x2002) return embeddedV4(hextets[1]!, hextets[2]!)

  return false
}

function expandIpv6(value: string): number[] | null {
  const halves = value.split('::')
  if (halves.length > 2) return null
  const parse = (part: string) => (part ? part.split(':') : [])
  const head = parse(halves[0] ?? '')
  const tail = halves.length === 2 ? parse(halves[1] ?? '') : []
  const missing = 8 - head.length - tail.length
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail]
  const out: number[] = []
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return null
    out.push(parseInt(group, 16))
  }
  return out
}

/** True for localhost / internal / metadata-style hostnames (not public DNS names). */
export function isBlockedOutboundHostname(host: string): boolean {
  const h = normalizeHostname(host)
  if (!h) return true
  if (BLOCKED_OUTBOUND_HOSTNAMES.has(h)) return true
  if (
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.lan') ||
    h.endsWith('.home') ||
    h.endsWith('.corp')
  ) {
    return true
  }
  if (h === '::1' || h === '[::1]') return true
  if (parseIpv4(h) || h.includes(':')) return isBlockedOutboundIp(h)
  return false
}

async function defaultResolveDns(
  hostname: string,
  recordType: 'A' | 'AAAA',
): Promise<string[]> {
  try {
    return await Deno.resolveDns(hostname, recordType)
  } catch {
    return []
  }
}

/** Result of an outbound SSRF check: connect to `connectHost`, TLS-verify as `hostname`. */
export type SafeOutboundTarget = {
  /** Original hostname (or literal) for TLS SNI / certificate verification. */
  hostname: string
  /** Address used for TCP connect — pinned public IP when DNS was used. */
  connectHost: string
}

function formatConnectHost(ip: string): string {
  const raw = stripIpBrackets(ip)
  return raw.includes(':') ? `[${raw}]` : raw
}

/**
 * Resolve host and reject private/link-local/metadata targets before TCP connect.
 * Returns a DNS-pinned connect address so later TCP/TLS cannot rebind to a private IP.
 * Synthetic `*.example.test` hosts are allowed (mailbox test short-circuit / unit doubles).
 */
export async function assertSafeOutboundHost(
  host: string,
  resolveDns: OutboundDnsResolveFn = defaultResolveDns,
): Promise<SafeOutboundTarget> {
  const h = host.trim()
  if (!h) {
    throw new ImapSyncError(
      'imap_host_blocked',
      'Mailbox host is empty',
      false,
      'connect',
    )
  }

  if (isSyntheticImapHost(h)) {
    return { hostname: h, connectHost: h }
  }

  if (isBlockedOutboundHostname(h)) {
    throw new ImapSyncError(
      'imap_host_blocked',
      'Mailbox host is not allowed (private or internal name)',
      false,
      'connect',
    )
  }

  // Literal IP — no DNS needed.
  const literal = stripIpBrackets(h)
  if (parseIpv4(literal) || literal.includes(':')) {
    if (isBlockedOutboundIp(literal)) {
      throw new ImapSyncError(
        'imap_host_blocked',
        'Mailbox host address is not allowed',
        false,
        'connect',
      )
    }
    return { hostname: h, connectHost: formatConnectHost(literal) }
  }

  const normalized = normalizeHostname(h)
  const [aRecords, aaaaRecords] = await Promise.all([
    resolveDns(normalized, 'A'),
    resolveDns(normalized, 'AAAA'),
  ])
  const addrs = [...aRecords, ...aaaaRecords]
  if (addrs.length === 0) {
    throw new ImapSyncError(
      'imap_connection_failed',
      'Mailbox host could not be resolved',
      false,
      'connect',
    )
  }
  for (const addr of addrs) {
    if (isBlockedOutboundIp(addr)) {
      throw new ImapSyncError(
        'imap_host_blocked',
        'Mailbox host resolves to a blocked address',
        false,
        'connect',
      )
    }
  }

  // Prefer first A, then AAAA — pin that address for the TCP connect.
  const pinned = aRecords[0] ?? aaaaRecords[0]!
  return { hostname: normalized, connectHost: formatConnectHost(pinned) }
}

function timeoutStepFromLabel(label: string): string | null {
  const lower = label.toLowerCase()
  if (lower.includes('fetch')) return 'fetch'
  if (lower.includes('search')) return 'search'
  if (lower.includes('select')) return 'select'
  if (lower.includes('login') || lower.includes('probe')) return 'login'
  if (
    lower.includes('connect') || lower.includes('greeting') ||
    lower.includes('starttls')
  ) {
    return 'connect'
  }
  if (lower.includes('sync')) return 'sync'
  return null
}

/** Race a promise against a deadline; maps expiry / AbortError → `timeout`. */
export async function withImapTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
  step: string | null = timeoutStepFromLabel(label),
): Promise<T> {
  const budget = Math.max(1, Math.floor(ms))
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new ImapSyncError(
              'timeout',
              `${label} timed out after ${budget}ms`,
              false,
              step,
            ),
          )
        }, budget)
      }),
    ])
  } catch (error) {
    if (error instanceof ImapSyncError) throw error
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new ImapSyncError(
        'timeout',
        `${label} timed out after ${budget}ms`,
        false,
        step,
      )
    }
    const message = error instanceof Error ? error.message : String(error)
    if (/timed?\s*out|aborted|abort/i.test(message)) {
      throw new ImapSyncError(
        'timeout',
        `${label} timed out after ${budget}ms`,
        false,
        step,
      )
    }
    throw error
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** Short safe copy for Sync API clients (no host/password/body). */
export function safeMailboxSyncFailureMessage(
  code: string,
  step: string | null = null,
): { message: string; step: string | null } {
  const resolvedStep = step ??
    ({
      imap_auth_failed: 'login',
      imap_select_failed: 'select',
      imap_search_failed: 'search',
      imap_fetch_failed: 'fetch',
      imap_tls_failed: 'connect',
      imap_connection_failed: 'connect',
      imap_host_blocked: 'connect',
      credentials_missing: 'credentials',
      lease_error: 'lease',
      lease_held: 'lease',
      not_claimed: 'lease',
      timeout: null,
      sync_failed: 'sync',
    }[code] ?? null)

  const byCode: Record<string, string> = {
    timeout: resolvedStep
      ? `Mailbox sync timed out during ${resolvedStep}. Try Sync again, or reduce inbox load.`
      : 'Mailbox sync timed out. Try Sync again, or reduce inbox load.',
    imap_auth_failed: 'IMAP sign-in failed — check email and password (or app password).',
    imap_select_failed: 'Could not open the inbox (SELECT failed).',
    imap_search_failed: 'Could not search the inbox for recent messages.',
    imap_fetch_failed: 'Could not download message contents from the mail server.',
    imap_tls_failed:
      'Secure connection failed — try a different security setting (SSL / STARTTLS).',
    imap_connection_failed:
      'Could not reach the mail server — check host, port, and security settings.',
    imap_host_blocked:
      'This mail host is not allowed — private, link-local, and metadata addresses are blocked.',
    credentials_missing: 'Mailbox credentials are missing — save a password, then try Sync again.',
    lease_error: 'Could not start sync — try again in a moment.',
    lease_held: 'Another sync is already running — wait a moment and try again.',
    not_claimed: 'Another sync is already running — wait a moment and try again.',
    sync_failed: 'Mailbox sync failed — try again or check mailbox settings.',
  }

  return {
    message: byCode[code] ?? `Mailbox sync failed (${code}).`,
    step: resolvedStep,
  }
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

/** IMAP SEARCH SINCE date: `01-Jan-2026` (UTC calendar day). */
export function formatImapSinceDate(
  lookbackDays: number,
  now = new Date(),
): string {
  const d = new Date(now.getTime() - Math.max(lookbackDays, 0) * 86_400_000)
  const day = String(d.getUTCDate()).padStart(2, '0')
  const month = MONTHS[d.getUTCMonth()]
  const year = d.getUTCFullYear()
  return `${day}-${month}-${year}`
}

export function parseAddressList(headerValue: string | undefined): Array<{
  email: string
  name: string | null
}> {
  if (!headerValue?.trim()) return []
  const results: Array<{ email: string; name: string | null }> = []
  const parts: string[] = []
  let current = ''
  let inQuotes = false
  for (const ch of headerValue) {
    if (ch === '"') inQuotes = !inQuotes
    if (ch === ',' && !inQuotes) {
      parts.push(current)
      current = ''
      continue
    }
    current += ch
  }
  if (current.trim()) parts.push(current)

  for (const part of parts) {
    const angle = part.match(/^(.*?)<([^>]+)>\s*$/)
    if (angle) {
      const email = angle[2].trim().toLowerCase()
      const rawName = angle[1].trim().replace(/^"|"$/g, '')
      if (email.includes('@')) results.push({ email, name: rawName || null })
      continue
    }
    const email = part.trim().replace(/^<|>$/g, '').toLowerCase()
    if (email.includes('@')) results.push({ email, name: null })
  }
  return results
}

export function parseHeaderBlock(raw: string): Record<string, string> {
  const unfolded = raw.replace(/\r?\n[ \t]+/g, ' ')
  const headers: Record<string, string> = {}
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim().toLowerCase()
    const value = line.slice(idx + 1).trim()
    if (!key) continue
    if (headers[key]) headers[key] += `, ${value}`
    else headers[key] = value
  }
  return headers
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function normalizeCharset(charset: string): string {
  const c = charset.trim().toLowerCase().replace(/_/g, '-')
  if (c === 'utf8') return 'utf-8'
  if (c === 'us-ascii' || c === 'ascii') return 'utf-8'
  if (c === 'latin1' || c === 'latin-1' || c === 'iso-8859-1') {
    return 'iso-8859-1'
  }
  return c || 'utf-8'
}

function bytesToText(bytes: Uint8Array, charset: string): string {
  const label = normalizeCharset(charset)
  try {
    return new TextDecoder(label).decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

/** Decode quoted-printable body octets (soft line breaks + =XX). */
export function decodeQuotedPrintable(raw: string): Uint8Array {
  const stripped = raw.replace(/=\r?\n/g, '')
  const out: number[] = []
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i]
    if (ch === '=' && i + 2 < stripped.length) {
      const hex = stripped.slice(i + 1, i + 3)
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        out.push(Number.parseInt(hex, 16))
        i += 2
        continue
      }
    }
    out.push(stripped.charCodeAt(i) & 0xff)
  }
  return Uint8Array.from(out)
}

/** Decode base64 body (whitespace ignored). Truncated IMAP TEXT must not throw. */
export function decodeBase64Body(raw: string): Uint8Array {
  const cleaned = raw.replace(/\s+/g, '')
  if (!cleaned) return new Uint8Array()
  try {
    const padded = cleaned + '='.repeat((4 - (cleaned.length % 4)) % 4)
    const binary = atob(padded)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
    return out
  } catch {
    return new Uint8Array()
  }
}

function decodeTransferEncodingBytes(
  raw: string,
  cte: string | undefined,
): Uint8Array {
  const enc = (cte ?? '7bit').trim().toLowerCase()
  if (enc === 'quoted-printable') return decodeQuotedPrintable(raw)
  if (enc === 'base64') return decodeBase64Body(raw)
  return new TextEncoder().encode(raw)
}

function decodeTransferEncoding(
  raw: string,
  cte: string | undefined,
  charset: string,
): string {
  return bytesToText(decodeTransferEncodingBytes(raw, cte), charset)
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(bin)
}

function charsetFromContentType(contentType: string | undefined): string {
  const m = contentType?.match(/charset\s*=\s*"?([^";\s]+)"?/i)
  return m?.[1] ?? 'utf-8'
}

function stripHtmlToText(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

function looksLikeMultipartBody(body: string): boolean {
  const trimmed = body.replace(/^\uFEFF/, '').replace(/^\r?\n+/, '')
  if (!trimmed.startsWith('--')) return false
  return /^--\S[\s\S]*?\nContent-Type\s*:/i.test(trimmed)
}

const INLINE_IMAGE_MAX_BYTES = 100_000

type MimeNode = {
  headers: Record<string, string>
  rawBody: string
}

function isMultipartType(contentType: string): boolean {
  return contentType.toLowerCase().includes('multipart/')
}

function boundaryFromContentType(contentType: string): string | null {
  const m = contentType.match(/boundary\s*=\s*"?([^";\s]+)"?/i)
  return m?.[1] ?? null
}

function filenameFromPartHeaders(
  headers: Record<string, string>,
  contentType: string,
): string {
  const dispo = headers['content-disposition'] ?? ''
  const star = dispo.match(/filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i)
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1].replace(/"/g, '').trim())
    } catch {
      // fall through
    }
  }
  const plain = dispo.match(/filename\s*=\s*"?([^";]+)"?/i)
  if (plain?.[1]) return plain[1].trim()
  const name = contentType.match(/name\s*=\s*"?([^";]+)"?/i)
  if (name?.[1]) return name[1].trim()
  return 'attachment'
}

function splitMultipart(body: string, boundary: string): MimeNode[] {
  const delim = new RegExp(
    `(?:^|\r?\n)--${escapeRegExp(boundary)}(?:--)?(?=\r?\n|$)`,
  )
  const segments = body.split(delim)
  const nodes: MimeNode[] = []
  for (const segment of segments) {
    if (!segment || !/\S/.test(segment)) continue
    const headerEnd = segment.search(/\r?\n\r?\n/)
    if (headerEnd < 0) continue
    const headers = parseHeaderBlock(segment.slice(0, headerEnd))
    const rawBody = segment.slice(headerEnd).replace(/^\r?\n\r?\n/, '').replace(
      /^\r?\n/,
      '',
    )
    nodes.push({ headers, rawBody })
  }
  return nodes
}

function collectMime(
  node: MimeNode,
  acc: {
    plain: string | null
    html: string | null
    attachments: MailboxAttachmentMeta[]
    cid: Map<string, string>
  },
): void {
  const contentType = node.headers['content-type'] ?? 'text/plain'
  const ctLower = contentType.toLowerCase()
  const dispo = (node.headers['content-disposition'] ?? '').toLowerCase()

  if (isMultipartType(contentType)) {
    const boundary = boundaryFromContentType(contentType)
    if (!boundary) return
    for (const child of splitMultipart(node.rawBody, boundary)) {
      collectMime(child, acc)
    }
    return
  }

  const decodedBytes = decodeTransferEncodingBytes(
    node.rawBody,
    node.headers['content-transfer-encoding'],
  )
  const charset = charsetFromContentType(contentType)
  const isAttachment = dispo.includes('attachment')

  if (ctLower.includes('text/plain') && !isAttachment) {
    const text = bytesToText(decodedBytes, charset).replace(/\s+$/u, '')
    if (acc.plain === null && text) acc.plain = text
    return
  }
  if (ctLower.includes('text/html') && !isAttachment) {
    const html = bytesToText(decodedBytes, charset)
    if (acc.html === null && html.trim()) acc.html = html
    return
  }

  const filename = filenameFromPartHeaders(node.headers, contentType)
  const cidRaw = (node.headers['content-id'] ?? '').replace(/^<|>$/g, '')
    .trim()
  const mediaType = contentType.split(';')[0]?.trim() ||
    'application/octet-stream'
  acc.attachments.push({
    filename,
    content_type: mediaType,
    size: decodedBytes.length,
    content_id: cidRaw || null,
    inline: Boolean(cidRaw) || (dispo.includes('inline') && !isAttachment),
  })

  if (
    ctLower.startsWith('image/') &&
    cidRaw &&
    decodedBytes.length > 0 &&
    decodedBytes.length <= INLINE_IMAGE_MAX_BYTES
  ) {
    acc.cid.set(
      cidRaw.toLowerCase(),
      `data:${mediaType};base64,${bytesToBase64(decodedBytes)}`,
    )
  }
}

/** Decode IMAP BODY[TEXT] plus optional envelope Content-Type / CTE. */
export function decodeMimeMessage(
  rawBody: string,
  headerContentType?: string,
  headerCte?: string,
): DecodedMimeBody {
  const acc = {
    plain: null as string | null,
    html: null as string | null,
    attachments: [] as MailboxAttachmentMeta[],
    cid: new Map<string, string>(),
  }
  const trimmed = rawBody.replace(/^\uFEFF/, '')
  const ct = headerContentType ?? ''
  if (isMultipartType(ct) || looksLikeMultipartBody(trimmed)) {
    const firstLine = trimmed.replace(/^\r?\n+/, '').match(/^--([^\r\n]+)/)
    let boundary = boundaryFromContentType(ct)
    if (!boundary && firstLine?.[1]) {
      boundary = firstLine[1].endsWith('--') ? firstLine[1].slice(0, -2) : firstLine[1]
    }
    if (boundary) {
      collectMime(
        {
          headers: {
            'content-type': ct || `multipart/mixed; boundary="${boundary}"`,
          },
          rawBody: trimmed,
        },
        acc,
      )
    }
  } else if (trimmed) {
    const decoded = decodeTransferEncoding(
      trimmed,
      headerCte,
      charsetFromContentType(ct),
    )
    if (ct.toLowerCase().includes('text/html')) acc.html = decoded
    else acc.plain = decoded
  }

  let html = acc.html
  if (html && acc.cid.size > 0) {
    html = html.replace(/cid:([^"'\s>]+)/gi, (all, id: string) => {
      const key = String(id).replace(/^<|>$/g, '').trim().toLowerCase()
      return acc.cid.get(key) ?? all
    })
  }

  const text = acc.plain && acc.plain.length > 0
    ? acc.plain
    : html
    ? stripHtmlToText(html)
    : trimmed && !looksLikeMultipartBody(trimmed)
    ? trimmed
    : acc.plain ?? ''

  return { text, html, attachments: acc.attachments }
}

/**
 * Turn IMAP BODY[TEXT] into displayable plain text.
 * Prefers nested multipart text/plain; decodes quoted-printable / base64; HTML→text fallback.
 */
export function decodeMimeBodyText(
  raw: string,
  headerContentType?: string,
  headerCte?: string,
): string {
  if (!raw) return ''
  return decodeMimeMessage(raw, headerContentType, headerCte).text
}

export function emptyMailboxSyncCursor(
  uidvalidity: number | null = null,
): MailboxSyncCursor {
  return {
    uidvalidity,
    highUid: null,
    lowUid: null,
    catchupComplete: false,
  }
}

export function parseUidValidity(
  untagged: string[],
  statusText = '',
): number | null {
  const blob = [...untagged, statusText].join('\n')
  const m = blob.match(/UIDVALIDITY\s+(\d+)/i)
  if (!m) return null
  const n = Number(m[1])
  return Number.isFinite(n) && n > 0 ? n : null
}

export function selectUidsForCycle(
  allUids: number[],
  cursor: MailboxSyncCursor,
  budget: number,
): { uids: number[]; mode: 'first' | 'newer' | 'older' | 'idle' } {
  const sorted = [
    ...new Set(allUids.filter((u) => Number.isFinite(u) && u > 0)),
  ]
    .sort((a, b) => a - b)
  const n = Math.max(1, Math.floor(budget))
  if (sorted.length === 0) return { uids: [], mode: 'idle' }

  if (cursor.catchupComplete) {
    if (cursor.highUid == null) {
      return { uids: sorted.slice(-n), mode: 'first' }
    }
    const highUid = cursor.highUid
    const newer = sorted.filter((u) => u > highUid)
    return { uids: newer.slice(-n), mode: newer.length > 0 ? 'newer' : 'idle' }
  }

  if (cursor.highUid == null || cursor.lowUid == null) {
    return { uids: sorted.slice(-n), mode: 'first' }
  }

  const highUid = cursor.highUid
  const lowUid = cursor.lowUid
  const newer = sorted.filter((u) => u > highUid)
  if (newer.length > 0) {
    return { uids: newer.slice(-n), mode: 'newer' }
  }
  const older = sorted.filter((u) => u < lowUid)
  if (older.length === 0) return { uids: [], mode: 'idle' }
  return { uids: older.slice(-n), mode: 'older' }
}

export function selectNewAgentUids(allUids: number[], cursor: MailboxSyncCursor, budget: number): {
  uids: number[]
  mode: 'newer' | 'idle'
} {
  const high = cursor.highUid ?? 0
  if (cursor.highUid === null && !cursor.catchupComplete) {
    // Existing mail must never trigger automatic replies on first connect or UID reset.
    cursor.highUid = allUids.reduce((max, uid) => Math.max(max, uid), 0)
    cursor.catchupComplete = true
    return { uids: [], mode: 'idle' }
  }
  const uids = allUids.filter((uid) => uid > high).sort((a, b) => a - b).slice(0, budget)
  return { uids, mode: uids.length ? 'newer' : 'idle' }
}

export function applyFetchedUid(
  cursor: MailboxSyncCursor,
  uid: number,
  mode: 'first' | 'newer' | 'older',
): MailboxSyncCursor {
  if (mode === 'newer') {
    return { ...cursor, highUid: Math.max(cursor.highUid ?? uid, uid) }
  }
  if (mode === 'older') {
    return { ...cursor, lowUid: Math.min(cursor.lowUid ?? uid, uid) }
  }
  return {
    ...cursor,
    highUid: Math.max(cursor.highUid ?? uid, uid),
    lowUid: Math.min(cursor.lowUid ?? uid, uid),
  }
}

export function catchupIsComplete(
  allUids: number[],
  cursor: MailboxSyncCursor,
): boolean {
  if (cursor.highUid == null || cursor.lowUid == null) return false
  return allUids.every((u) => u <= cursor.highUid! && u >= cursor.lowUid!)
}

function quoteImapString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function resolveImapAuth(
  options: { auth?: ImapAuth; username?: string; password?: string },
): ImapAuth {
  if (options.auth) return options.auth
  const username = options.username?.trim() ?? ''
  const password = options.password ?? ''
  if (!username || !password) {
    throw new ImapSyncError(
      'credentials_missing',
      'IMAP username and password are required',
      true,
      'login',
    )
  }
  return { type: 'password', username, password }
}

async function imapAuthenticate(
  session: {
    command: (
      cmd: string,
      label?: string,
    ) => Promise<{ status: string; text: string }>
  },
  auth: ImapAuth,
): Promise<void> {
  if (auth.type === 'password') {
    const login = await session.command(
      `LOGIN ${quoteImapString(auth.username)} ${quoteImapString(auth.password)}`,
    )
    if (login.status !== 'OK') {
      throw new ImapSyncError(
        'imap_auth_failed',
        `IMAP LOGIN failed: ${login.text}`,
        true,
        'login',
      )
    }
    return
  }

  const sasl = buildXoauth2SaslString(auth.username, auth.accessToken)
  const login = await session.command(`AUTHENTICATE XOAUTH2 ${sasl}`)
  if (login.status !== 'OK') {
    throw new ImapSyncError(
      'imap_auth_failed',
      `IMAP XOAUTH2 failed: ${login.text}`,
      true,
      'login',
    )
  }
}

export type ImapByteConn = {
  read(p: Uint8Array): Promise<number | null>
  write(p: Uint8Array): Promise<number>
  close(): void
}

type ByteConn = ImapByteConn

/**
 * Test helper: run one IMAP command against a scripted byte stream.
 * Caller supplies the server response (no greeting); first tag is A0001.
 */
export async function runImapCommandForTests(
  conn: ImapByteConn,
  payload: string,
  label = 'IMAP FETCH',
  commandTimeoutMs = 5_000,
): Promise<{ status: string; text: string; untagged: string[] }> {
  const session = new ImapSession(conn, commandTimeoutMs)
  try {
    return await session.command(payload, label)
  } finally {
    session.close()
  }
}

class ImapSession {
  private conn: ByteConn
  private buffer = new Uint8Array(0)
  private tagSeq = 0
  private readonly decoder = new TextDecoder()
  private readonly encoder = new TextEncoder()
  private readonly commandTimeoutMs: number

  constructor(conn: ByteConn, commandTimeoutMs = IMAP_COMMAND_TIMEOUT_MS) {
    this.conn = conn
    this.commandTimeoutMs = commandTimeoutMs
  }

  close() {
    try {
      this.conn.close()
    } catch {
      /* ignore */
    }
  }

  private async fill(minBytes: number): Promise<void> {
    if (this.buffer.length >= minBytes) return
    // Allocate once for the full requirement so large literals are not re-copied per chunk.
    const next = new Uint8Array(Math.max(minBytes, this.buffer.length + 8192))
    next.set(this.buffer)
    let filled = this.buffer.length
    while (filled < minBytes) {
      const n = await this.conn.read(next.subarray(filled))
      if (n === null) {
        throw new ImapSyncError(
          'imap_connection_failed',
          'IMAP connection closed',
        )
      }
      filled += n
    }
    this.buffer = next.subarray(0, filled)
  }

  private async readLineBytes(): Promise<Uint8Array> {
    while (true) {
      for (let i = 0; i < this.buffer.length - 1; i++) {
        if (this.buffer[i] === 0x0d && this.buffer[i + 1] === 0x0a) {
          const line = this.buffer.subarray(0, i)
          this.buffer = this.buffer.subarray(i + 2)
          return line
        }
      }
      await this.fill(this.buffer.length + 1)
    }
  }

  private async readExact(n: number): Promise<Uint8Array> {
    await this.fill(n)
    const out = this.buffer.subarray(0, n)
    this.buffer = this.buffer.subarray(n)
    return out
  }

  async readGreeting(): Promise<void> {
    const line = this.decoder.decode(await this.readLineBytes())
    if (!/^\* (OK|PREAUTH)/i.test(line)) {
      throw new ImapSyncError(
        'imap_connection_failed',
        `Unexpected IMAP greeting: ${line}`,
      )
    }
  }

  async command(
    payload: string,
    label = 'IMAP command',
  ): Promise<{ status: string; text: string; untagged: string[] }> {
    return await withImapTimeout(
      this.commandInner(payload),
      this.commandTimeoutMs,
      label,
    )
  }

  private async commandInner(
    payload: string,
  ): Promise<{ status: string; text: string; untagged: string[] }> {
    const tag = `A${String(++this.tagSeq).padStart(4, '0')}`
    await this.conn.write(this.encoder.encode(`${tag} ${payload}\r\n`))

    const untagged: string[] = []
    while (true) {
      let line = this.decoder.decode(await this.readLineBytes())

      const literalMatch = line.match(/\{(\d+)\}$/)
      if (literalMatch) {
        const size = Number(literalMatch[1])
        if (!Number.isSafeInteger(size) || size > IMAP_MAX_LITERAL_BYTES) {
          throw new ImapSyncError(
            'imap_protocol_error',
            'IMAP server sent an oversized literal',
          )
        }
        // RFC 3501: `{n} CRLF` then exactly n octets; response continues immediately
        // (often `)` or the next BODY token). Do NOT consume a phantom post-literal CRLF.
        const literal = await this.readExact(size)
        line = `${line}\n${this.decoder.decode(literal)}`
        untagged.push(line)
        continue
      }

      if (line.startsWith('* ') || line.startsWith('+ ')) {
        untagged.push(line)
        continue
      }

      if (line.startsWith(`${tag} `)) {
        const rest = line.slice(tag.length + 1)
        const status = rest.split(/\s+/, 1)[0]?.toUpperCase() ?? 'BAD'
        return { status, text: rest, untagged }
      }

      untagged.push(line)
    }
  }
}

/** Minimal session surface for probe/sync + test doubles. */
export type ImapSessionLike = {
  command(
    payload: string,
    label?: string,
  ): Promise<{ status: string; text: string; untagged: string[] }>
  readGreeting(): Promise<void>
  close(): void
}

export type OpenImapFn = (
  host: string,
  port: number,
  security: ImapSecurity,
  connectTimeoutMs: number,
  commandTimeoutMs: number,
) => Promise<ImapSessionLike>

async function openImapConnection(
  host: string,
  port: number,
  security: ImapSecurity,
  connectTimeoutMs = IMAP_CONNECT_TIMEOUT_MS,
  commandTimeoutMs = IMAP_COMMAND_TIMEOUT_MS,
): Promise<ImapSessionLike> {
  const deadline = Date.now() + Math.max(1, connectTimeoutMs)
  const remaining = () => Math.max(1, deadline - Date.now())

  // Reject private/link-local/metadata targets and pin the resolved address.
  const target = await assertSafeOutboundHost(host)

  try {
    // Always TCP-connect to the pinned address, then startTls with the original
    // hostname so SNI/cert verification stay correct (closes DNS rebinding).
    const plain = await withImapTimeout(
      Deno.connect({ hostname: target.connectHost, port }),
      remaining(),
      'IMAP connect',
    )

    if (security === 'tls') {
      const conn = await withImapTimeout(
        Deno.startTls(plain, { hostname: target.hostname }),
        remaining(),
        'IMAP TLS handshake',
      )
      const session = new ImapSession(conn, commandTimeoutMs)
      await withImapTimeout(
        session.readGreeting(),
        remaining(),
        'IMAP greeting',
      )
      return session
    }

    const session = new ImapSession(plain, commandTimeoutMs)
    await withImapTimeout(session.readGreeting(), remaining(), 'IMAP greeting')

    if (security === 'none') return session

    const started = await session.command('STARTTLS')
    if (started.status !== 'OK') {
      session.close()
      throw new ImapSyncError(
        'imap_tls_failed',
        `STARTTLS failed: ${started.text}`,
      )
    }

    // Upgrade the same TCP connection. Do not close `session` first (would close plain).
    const tlsConn = await withImapTimeout(
      Deno.startTls(plain, { hostname: target.hostname }),
      remaining(),
      'IMAP STARTTLS upgrade',
    )
    return new ImapSession(tlsConn, commandTimeoutMs)
  } catch (error) {
    if (error instanceof ImapSyncError) throw error
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new ImapSyncError('timeout', 'IMAP connect timed out')
    }
    const message = error instanceof Error ? error.message : 'connection failed'
    if (/timed?\s*out|aborted|abort/i.test(message)) {
      throw new ImapSyncError('timeout', message)
    }
    const code = /tls|certificate|ssl/i.test(message) ? 'imap_tls_failed' : 'imap_connection_failed'
    throw new ImapSyncError(code, message)
  }
}

let openImapConnectionImpl: OpenImapFn = openImapConnection

/** Test seam — pass null to restore the real opener. */
export function setOpenImapConnectionForTests(fn: OpenImapFn | null): void {
  openImapConnectionImpl = fn ?? openImapConnection
}

function extractUidList(untagged: string[]): number[] {
  const uids: number[] = []
  for (const line of untagged) {
    const m = line.match(/^\* SEARCH(?:\s+(.+))?$/i)
    if (!m?.[1]?.trim()) continue
    for (const tok of m[1].trim().split(/\s+/)) {
      const n = Number(tok)
      if (Number.isFinite(n) && n > 0) uids.push(n)
    }
  }
  return uids
}

// commandInner keeps each protocol line and its exact literal together. Never
// parse message content as protocol, or count decoded characters as wire bytes.
export function extractBodyLiteral(block: string[], sectionPrefix: string): string | null {
  for (const part of block) {
    const boundary = part.indexOf('\n')
    if (boundary < 0) continue
    const metadata = part.slice(0, boundary).toUpperCase()
    if (metadata.includes(`BODY[${sectionPrefix.toUpperCase()}`)) {
      return part.slice(boundary + 1)
    }
  }
  return null
}

function extractUid(block: string): number | null {
  const m = block.match(/\bUID (\d+)\b/i)
  return m ? Number(m[1]) : null
}

function extractInternalDate(block: string): string | null {
  const m = block.match(/INTERNALDATE "([^"]+)"/i)
  return m?.[1] ?? null
}

function parseInternalDate(raw: string | null): string {
  if (!raw) return new Date().toISOString()
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return new Date().toISOString()
  return d.toISOString()
}

function splitFetchBlocks(untagged: string[]): string[][] {
  const blocks: string[][] = []
  for (const part of untagged) {
    if (/^\* \d+ FETCH /i.test(part)) blocks.push([part])
    else if (!part.startsWith('* ')) blocks.at(-1)?.push(part)
  }
  return blocks
}

/**
 * Live IMAP probe: connect + LOGIN/XOAUTH2 + LOGOUT.
 * Throws ImapSyncError (`timeout` / `imap_auth_failed` / `imap_connection_failed` / `imap_tls_failed`).
 */
export async function probeImap(options: ImapProbeOptions): Promise<void> {
  const connectTimeoutMs = options.connectTimeoutMs ?? IMAP_CONNECT_TIMEOUT_MS
  const commandTimeoutMs = options.commandTimeoutMs ?? IMAP_COMMAND_TIMEOUT_MS
  const overallTimeoutMs = options.overallTimeoutMs ?? IMAP_PROBE_TIMEOUT_MS
  const auth = resolveImapAuth(options)

  await withImapTimeout(
    (async () => {
      const session = await openImapConnectionImpl(
        options.host,
        options.port,
        options.security,
        connectTimeoutMs,
        commandTimeoutMs,
      )
      try {
        await imapAuthenticate(session, auth)
        await session.command('LOGOUT').catch(() => undefined)
      } finally {
        session.close()
      }
    })(),
    overallTimeoutMs,
    'IMAP probe',
  )
}

export async function fetchInboundFromImap(
  options: ImapFetchOptions,
): Promise<InboundImapMessage[]> {
  const result = await runImapInboxSync(options)
  return result.messages
}

export async function runImapInboxSync(
  options: ImapFetchOptions,
): Promise<ImapInboxSyncResult> {
  const connectTimeoutMs = options.connectTimeoutMs ?? IMAP_CONNECT_TIMEOUT_MS
  const commandTimeoutMs = options.commandTimeoutMs ?? IMAP_COMMAND_TIMEOUT_MS
  const overallTimeoutMs = options.overallTimeoutMs ??
    IMAP_SYNC_OVERALL_TIMEOUT_MS
  const deadline = Date.now() + Math.max(1, overallTimeoutMs)

  return await fetchInboundFromImapInner(
    options,
    connectTimeoutMs,
    commandTimeoutMs,
    deadline,
  )
}

function parseFetchBlockToMessage(
  block: string[],
  maxBodyBytes: number,
): InboundImapMessage | null {
  const metadata = block.map((part) => part.split('\n', 1)[0]).join(' ')
  const uid = extractUid(metadata)
  if (!uid) return null
  const headerRaw = extractBodyLiteral(block, 'HEADER.FIELDS') ?? ''
  const bodyRaw = extractBodyLiteral(block, 'TEXT') ?? ''
  const headers = parseHeaderBlock(headerRaw)
  const from = parseAddressList(headers['from'])[0] ?? {
    email: 'unknown@invalid',
    name: null,
  }
  const to = parseAddressList(headers['to'])
  const cc = parseAddressList(headers['cc'])
  const messageId = headers['message-id']?.trim()
  const inReplyTo = headers['in-reply-to']?.trim()
  const references = headers['references']?.trim()?.split(/\s+/).filter(Boolean) ?? []
  const providerMessageId = (messageId && messageId.length > 0 ? messageId : `imap-uid-${uid}`)
    .slice(0, 500)
  const providerThreadId = (inReplyTo || references[0] || providerMessageId)
    .slice(0, 500)
  const truncated = new TextEncoder().encode(bodyRaw).byteLength >= maxBodyBytes
  const decoded = decodeMimeMessage(
    bodyRaw,
    headers['content-type'],
    headers['content-transfer-encoding'],
  )
  const bodyText = decoded.text.slice(0, maxBodyBytes)
  const bodyHtml = decoded.html
    ? decoded.html.slice(0, Math.max(maxBodyBytes, decoded.html.length))
    : null
  return {
    provider_message_id: providerMessageId,
    provider_thread_id: providerThreadId,
    from_address: from.email,
    from_name: from.name,
    to_addresses: to,
    cc_addresses: cc,
    subject: (headers['subject'] ?? '').slice(0, 998),
    body_text: bodyText,
    body_html: bodyHtml,
    preview_text: bodyText.replace(/\s+/g, ' ').trim().slice(0, 160),
    received_at: parseInternalDate(extractInternalDate(metadata)),
    body_truncated: truncated,
    imap_uid: uid,
    attachments: decoded.attachments,
    auto_submitted: headers['auto-submitted']?.trim() || null,
    precedence: headers['precedence']?.trim() || null,
    list_id: headers['list-id']?.trim() || null,
  }
}

async function fetchInboundFromImapInner(
  options: ImapFetchOptions,
  connectTimeoutMs: number,
  commandTimeoutMs: number,
  deadline: number,
): Promise<ImapInboxSyncResult> {
  const auth = resolveImapAuth(options)
  const session = await openImapConnectionImpl(
    options.host,
    options.port,
    options.security,
    connectTimeoutMs,
    commandTimeoutMs,
  )
  let cursor = options.cursor ?? emptyMailboxSyncCursor()
  let timedOut = false
  const messages: InboundImapMessage[] = []
  let uidvalidity = cursor.uidvalidity ?? 0
  try {
    await imapAuthenticate(session, auth)

    const selected = await session.command('SELECT INBOX', 'IMAP SELECT')
    if (selected.status !== 'OK') {
      throw new ImapSyncError(
        'imap_select_failed',
        `SELECT INBOX failed: ${selected.text}`,
        false,
        'select',
      )
    }

    const parsedValidity = parseUidValidity(selected.untagged, selected.text)
    if (parsedValidity != null) {
      if (cursor.uidvalidity != null && cursor.uidvalidity !== parsedValidity) {
        cursor = emptyMailboxSyncCursor(parsedValidity)
      } else {
        cursor = { ...cursor, uidvalidity: parsedValidity }
      }
      uidvalidity = parsedValidity
    } else if (!uidvalidity) {
      uidvalidity = cursor.uidvalidity ?? 1
      cursor = { ...cursor, uidvalidity }
    }

    if (options.messageId !== undefined && !/^[!-~]{1,500}$/.test(options.messageId)) {
      throw new ImapSyncError('invalid_message_id', 'Invalid message ID')
    }
    const search = await session.command(
      options.messageId
        ? 'UID SEARCH HEADER Message-ID ' + quoteImapString(options.messageId)
        : 'UID SEARCH ALL',
      'IMAP SEARCH',
    )
    if (search.status !== 'OK') {
      throw new ImapSyncError(
        'imap_search_failed',
        `UID SEARCH failed: ${search.text}`,
        false,
        'search',
      )
    }

    const allUids = extractUidList(search.untagged)
    // Advance the agent watermark oldest-first. Taking only the newest batch
    // would silently skip external mail whenever more than one batch arrives.
    const selectedUids = options.newOnly
      ? selectNewAgentUids(allUids, cursor, options.maxMessages)
      : selectUidsForCycle(allUids, cursor, options.maxMessages)
    if (selectedUids.mode === 'idle') {
      cursor = {
        ...cursor,
        catchupComplete: catchupIsComplete(allUids, cursor) ||
          cursor.catchupComplete ||
          allUids.length === 0,
      }
      await session.command('LOGOUT').catch(() => undefined)
      return { messages, cursor, timedOut: false, uidvalidity }
    }

    const headerSection =
      'HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID IN-REPLY-TO REFERENCES CONTENT-TYPE CONTENT-TRANSFER-ENCODING AUTO-SUBMITTED PRECEDENCE LIST-ID)'
    const fetchSpec = `UID INTERNALDATE BODY.PEEK[${headerSection}] BODY.PEEK[TEXT]<0.${
      Math.max(1, options.maxBodyBytes)
    }>`

    const fetchOrder = options.newOnly
      ? selectedUids.uids
      : [...selectedUids.uids].sort((a, b) => b - a)
    for (const batch of chunkUids(fetchOrder, IMAP_FETCH_BATCH_SIZE)) {
      if (Date.now() >= deadline) {
        timedOut = true
        break
      }
      try {
        const fetch = await withImapTimeout(
          session.command(
            `UID FETCH ${batch.join(',')} (${fetchSpec})`,
            'IMAP FETCH',
          ),
          Math.max(1, deadline - Date.now()),
          'IMAP FETCH',
        )
        if (fetch.status !== 'OK') {
          throw new ImapSyncError(
            'imap_fetch_failed',
            `UID FETCH failed: ${fetch.text}`,
            false,
            'fetch',
          )
        }
        for (const block of splitFetchBlocks(fetch.untagged)) {
          const message = parseFetchBlockToMessage(block, options.maxBodyBytes)
          if (!message) continue
          messages.push(message)
          if (message.imap_uid != null) {
            cursor = applyFetchedUid(
              cursor,
              message.imap_uid,
              selectedUids.mode,
            )
          }
          if (options.onProgress) {
            await options.onProgress({
              message,
              cursor,
              uidvalidity,
              mode: selectedUids.mode,
            })
          }
        }
      } catch (error) {
        if (error instanceof ImapSyncError && error.code === 'timeout') {
          timedOut = true
          break
        }
        throw error
      }
    }

    if (!timedOut) {
      cursor = {
        ...cursor,
        catchupComplete: options.newOnly || catchupIsComplete(allUids, cursor),
      }
    }

    await session.command('LOGOUT').catch(() => undefined)
    return { messages, cursor, timedOut, uidvalidity }
  } finally {
    session.close()
  }
}
