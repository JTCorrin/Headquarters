/**
 * Minimal Deno SMTP client for reply-first outbound mail.
 * Reuses IMAP SSRF policy via assertSafeOutboundHost.
 */

import {
  assertSafeOutboundHost,
  ImapSyncError,
  isSyntheticImapHost,
  withImapTimeout,
} from './imap-inbound.ts'
import { buildXoauth2SaslString } from './mailbox-oauth.ts'

export type SmtpSecurity = 'tls' | 'starttls' | 'none'

export class SmtpSendError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly step: string | null = null,
  ) {
    super(message)
    this.name = 'SmtpSendError'
  }
}

export type SmtpAuth =
  | { type: 'password'; username: string; password: string }
  | { type: 'xoauth2'; username: string; accessToken: string }

export type SmtpAttachment = {
  filename: string
  contentType: string
  bytes: Uint8Array
}

export type SmtpSendOptions = {
  host: string
  port: number
  security: SmtpSecurity
  /** @deprecated Prefer `auth`. Kept for password-only callers. */
  username?: string
  /** @deprecated Prefer `auth`. Kept for password-only callers. */
  password?: string
  auth?: SmtpAuth
  from: string
  to: string | string[]
  cc?: string[]
  replyTo?: string | null
  autoSubmitted?: string | null
  subject: string
  bodyText: string
  bodyHtml?: string | null
  attachments?: SmtpAttachment[]
  inReplyTo?: string | null
  references?: string | null
  messageId: string
  /** Trusted infrastructure only; never set for user-supplied mailbox hosts. */
  allowPrivateHost?: boolean
  connectTimeoutMs?: number
  commandTimeoutMs?: number
}

export type SmtpSendResult = {
  message_id: string
  synthetic: boolean
}

const SMTP_CONNECT_TIMEOUT_MS = 15_000
const SMTP_COMMAND_TIMEOUT_MS = 30_000

export function isSyntheticSmtpHost(host: string): boolean {
  return isSyntheticImapHost(host)
}

/** Strip leading Re:/RE:/re: runs, then prefix a single Re:. */
export function replySubject(subject: string | null | undefined): string {
  const raw = (subject ?? '').trim()
  const stripped = raw.replace(/^(re:\s*)+/i, '').trim()
  const base = stripped.length > 0 ? stripped : '(no subject)'
  return `Re: ${base}`
}

/** Ensure Message-ID is angle-bracketed for SMTP headers. */
export function formatMessageIdHeader(id: string): string {
  const t = id.trim()
  if (!t) return t
  if (t.startsWith('<') && t.endsWith('>')) return t
  return `<${t}>`
}

export function generateOutboundMessageId(mailboxEmail: string): string {
  const domain = mailboxEmail.includes('@')
    ? mailboxEmail.split('@').pop()!.toLowerCase()
    : 'localhost'
  const uuid = crypto.randomUUID()
  return `<crm-outbound-${uuid}@${domain}>`
}

function encodeBase64(value: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(value)))
}

function encodeBase64Bytes(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary)
}

function wrapBase64(value: string): string {
  const lines: string[] = []
  for (let i = 0; i < value.length; i += 76) {
    lines.push(value.slice(i, i + 76))
  }
  return lines.join('\r\n')
}

function escapeMimeFilename(filename: string): string {
  return filename.replace(/[\r\n\0]/g, ' ').replace(/["\\]/g, '\\$&')
}

/** Reject CR/LF/NUL so header values and SMTP commands cannot be split or smuggled. */
function assertHeaderSafe(field: string, value: string): void {
  if (/[\r\n\0]/.test(value)) {
    throw new SmtpSendError('smtp_header_invalid', `${field} contains a line break`, 'build')
  }
}

/** Bare addr-spec for MAIL FROM / RCPT TO; accepts `addr` or `"Name" <addr>`. */
export function envelopeAddress(value: string): string {
  const trimmed = value.trim()
  const angle = trimmed.match(/<([^<>\s]+)>$/)
  const address = angle?.[1] ?? trimmed
  if (!address || /[\s<>\0]/.test(address)) {
    throw new SmtpSendError('smtp_address_invalid', 'Email address is invalid', 'envelope')
  }
  return address
}

function encodeHeaderUtf8(value: string): string {
  // ASCII-safe path: leave alone when no high bytes.
  if (/^[\x20-\x7E]*$/.test(value)) return value
  const b64 = encodeBase64(value)
  return `=?UTF-8?B?${b64}?=`
}

function buildMimeBodyPart(options: {
  bodyText: string
  bodyHtml?: string | null
}): { contentType: string; body: string } {
  const text = options.bodyText ?? ''
  const html = options.bodyHtml?.trim()
  if (html) {
    const boundary = `crm-alt-${crypto.randomUUID()}`
    const parts: string[] = [
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      text.replace(/\r?\n/g, '\r\n'),
      `--${boundary}`,
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      html.replace(/\r?\n/g, '\r\n'),
      `--${boundary}--`,
    ]
    return {
      contentType: `multipart/alternative; boundary="${boundary}"`,
      body: parts.join('\r\n'),
    }
  }
  return {
    contentType: 'text/plain; charset=utf-8',
    body: [
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      text.replace(/\r?\n/g, '\r\n'),
    ].join('\r\n'),
  }
}

export function buildMimeMessage(options: {
  from: string
  to: string | string[]
  cc?: string[]
  replyTo?: string | null
  autoSubmitted?: string | null
  subject: string
  bodyText: string
  bodyHtml?: string | null
  attachments?: SmtpAttachment[]
  messageId: string
  inReplyTo?: string | null
  references?: string | null
  date?: Date
}): string {
  const toHeader = Array.isArray(options.to) ? options.to.join(', ') : options.to
  const ccHeader = options.cc && options.cc.length > 0 ? options.cc.join(', ') : ''
  const replyToHeader = options.replyTo?.trim() ?? ''
  const autoSubmittedHeader = options.autoSubmitted?.trim() ?? ''
  assertHeaderSafe('From', options.from)
  assertHeaderSafe('To', toHeader)
  if (ccHeader) assertHeaderSafe('Cc', ccHeader)
  if (replyToHeader) assertHeaderSafe('Reply-To', replyToHeader)
  if (autoSubmittedHeader) assertHeaderSafe('Auto-Submitted', autoSubmittedHeader)
  assertHeaderSafe('Message-ID', options.messageId)
  assertHeaderSafe('In-Reply-To', options.inReplyTo ?? '')
  assertHeaderSafe('References', options.references ?? '')
  for (const attachment of options.attachments ?? []) {
    assertHeaderSafe('Attachment content type', attachment.contentType)
  }
  const date = (options.date ?? new Date()).toUTCString()
  const messageId = formatMessageIdHeader(options.messageId)
  const lines: string[] = [
    `From: ${options.from}`,
    `To: ${toHeader}`,
    ...(ccHeader ? [`Cc: ${ccHeader}`] : []),
    ...(replyToHeader ? [`Reply-To: ${replyToHeader}`] : []),
    `Subject: ${encodeHeaderUtf8(options.subject)}`,
    `Date: ${date}`,
    `Message-ID: ${messageId}`,
    ...(autoSubmittedHeader ? [`Auto-Submitted: ${autoSubmittedHeader}`] : []),
    'MIME-Version: 1.0',
  ]
  const inReplyTo = options.inReplyTo?.trim()
  if (inReplyTo) {
    lines.push(`In-Reply-To: ${formatMessageIdHeader(inReplyTo)}`)
  }
  const references = options.references?.trim() || inReplyTo
  if (references) {
    lines.push(`References: ${formatMessageIdHeader(references)}`)
  }

  const attachments = options.attachments ?? []
  const bodyPart = buildMimeBodyPart({
    bodyText: options.bodyText,
    bodyHtml: options.bodyHtml,
  })

  if (attachments.length > 0) {
    const mixedBoundary = `crm-mixed-${crypto.randomUUID()}`
    lines.push(
      `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
      '',
    )
    lines.push(`--${mixedBoundary}`)
    if (bodyPart.contentType.startsWith('multipart/alternative')) {
      lines.push(bodyPart.body)
    } else {
      lines.push(bodyPart.body)
    }
    for (const attachment of attachments) {
      const filename = escapeMimeFilename(
        attachment.filename.trim() || 'attachment',
      )
      lines.push(`--${mixedBoundary}`)
      lines.push(
        `Content-Type: ${attachment.contentType}; name="${filename}"`,
        'Content-Transfer-Encoding: base64',
        `Content-Disposition: attachment; filename="${filename}"`,
        '',
        wrapBase64(encodeBase64Bytes(attachment.bytes)),
      )
    }
    lines.push(`--${mixedBoundary}--`)
  } else if (bodyPart.contentType.startsWith('multipart/alternative')) {
    lines.push(bodyPart.body)
  } else {
    lines.push(bodyPart.body)
  }

  // SMTP DATA body must end with CRLF before the terminating ".".
  let raw = lines.join('\r\n')
  if (!raw.endsWith('\r\n')) raw += '\r\n'
  return raw
}

type SmtpConn = Deno.TcpConn | Deno.TlsConn

// TCP and TLS writes can accept only part of the buffer, especially for PDF attachments.
export async function writeSmtpBytes(conn: Pick<SmtpConn, 'write'>, bytes: Uint8Array) {
  let offset = 0
  while (offset < bytes.length) {
    const written = await conn.write(bytes.subarray(offset))
    if (written <= 0) throw new SmtpSendError('smtp_send_failed', 'SMTP write stalled', 'send')
    offset += written
  }
}

class SmtpSession {
  private buffer = new Uint8Array(0)
  private readonly decoder = new TextDecoder()
  private readonly encoder = new TextEncoder()

  constructor(
    private conn: SmtpConn,
    private readonly commandTimeoutMs: number,
  ) {}

  close(): void {
    try {
      this.conn.close()
    } catch {
      // ignore
    }
  }

  private async readMore(): Promise<boolean> {
    const chunk = new Uint8Array(8192)
    const n = await this.conn.read(chunk)
    if (n === null || n === 0) return false
    const next = new Uint8Array(this.buffer.length + n)
    next.set(this.buffer)
    next.set(chunk.subarray(0, n), this.buffer.length)
    this.buffer = next
    return true
  }

  /** Read a full SMTP multi-line reply (ends when line is `NNN ` not `NNN-`). */
  async readReply(label = 'SMTP'): Promise<{ code: number; text: string }> {
    return await withImapTimeout(
      this.readReplyInner(),
      this.commandTimeoutMs,
      label,
    )
  }

  private async readReplyInner(): Promise<{ code: number; text: string }> {
    const lines: string[] = []
    for (;;) {
      const nl = this.buffer.indexOf(0x0a)
      if (nl < 0) {
        const ok = await this.readMore()
        if (!ok) {
          throw new SmtpSendError(
            'smtp_connection_failed',
            'SMTP connection closed',
            'read',
          )
        }
        continue
      }
      let lineBytes = this.buffer.subarray(0, nl)
      this.buffer = this.buffer.subarray(nl + 1)
      if (lineBytes.length > 0 && lineBytes[lineBytes.length - 1] === 0x0d) {
        lineBytes = lineBytes.subarray(0, lineBytes.length - 1)
      }
      const line = this.decoder.decode(lineBytes)
      lines.push(line)
      const m = line.match(/^(\d{3})([ -])/)
      if (!m) continue
      if (m[2] === ' ') {
        const code = Number(m[1])
        return { code, text: lines.join('\n') }
      }
    }
  }

  async expect(okCodes: number[], label: string): Promise<string> {
    const reply = await this.readReply(label)
    if (!okCodes.includes(reply.code)) {
      throw new SmtpSendError(
        'smtp_protocol_error',
        `${label} failed: ${reply.text}`,
        label,
      )
    }
    return reply.text
  }

  async writeLine(line: string): Promise<void> {
    const payload = this.encoder.encode(`${line}\r\n`)
    await withImapTimeout(
      writeSmtpBytes(this.conn, payload),
      this.commandTimeoutMs,
      'SMTP write',
    )
  }

  async writeRaw(data: string): Promise<void> {
    // Dot-stuff lines that begin with '.'
    const stuffed = data.replace(/^\./gm, '..')
    const payload = this.encoder.encode(stuffed)
    await withImapTimeout(
      writeSmtpBytes(this.conn, payload),
      this.commandTimeoutMs,
      'SMTP DATA write',
    )
  }
}

export type OpenSmtpFn = (
  host: string,
  port: number,
  security: SmtpSecurity,
  connectTimeoutMs: number,
  commandTimeoutMs: number,
  allowPrivateHost?: boolean,
) => Promise<SmtpSession>

async function openSmtpConnection(
  host: string,
  port: number,
  security: SmtpSecurity,
  connectTimeoutMs: number,
  commandTimeoutMs: number,
  allowPrivateHost = false,
): Promise<SmtpSession> {
  const deadline = Date.now() + Math.max(1, connectTimeoutMs)
  const remaining = () => Math.max(1, deadline - Date.now())

  // Trusted system mail may target private infra (e.g. Mailpit). User mailboxes never set this.
  const target = allowPrivateHost
    ? { hostname: host.trim(), connectHost: host.trim() }
    : await assertSafeOutboundHost(host)

  try {
    const plain = await withImapTimeout(
      Deno.connect({ hostname: target.connectHost, port }),
      remaining(),
      'SMTP connect',
    )

    if (security === 'tls') {
      const conn = await withImapTimeout(
        Deno.startTls(plain, { hostname: target.hostname }),
        remaining(),
        'SMTP TLS handshake',
      )
      const session = new SmtpSession(conn, commandTimeoutMs)
      await session.expect([220], 'SMTP greeting')
      return session
    }

    const session = new SmtpSession(plain, commandTimeoutMs)
    await session.expect([220], 'SMTP greeting')

    if (security === 'none') return session

    await session.writeLine(`EHLO crm.local`)
    await session.expect([250], 'SMTP EHLO')
    await session.writeLine('STARTTLS')
    await session.expect([220], 'SMTP STARTTLS')

    const tlsConn = await withImapTimeout(
      Deno.startTls(plain, { hostname: target.hostname }),
      remaining(),
      'SMTP STARTTLS upgrade',
    )
    return new SmtpSession(tlsConn, commandTimeoutMs)
  } catch (error) {
    if (error instanceof SmtpSendError) throw error
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new SmtpSendError('timeout', 'SMTP connect timed out', 'connect')
    }
    const message = error instanceof Error ? error.message : 'connection failed'
    if (/timed?\s*out|aborted|abort/i.test(message)) {
      throw new SmtpSendError('timeout', message, 'connect')
    }
    const code = /tls|certificate|ssl/i.test(message) ? 'smtp_tls_failed' : 'smtp_connection_failed'
    throw new SmtpSendError(code, message, 'connect')
  }
}

let openSmtpConnectionImpl: OpenSmtpFn = openSmtpConnection

/** Test seam — pass null to restore the real opener. */
export function setOpenSmtpConnectionForTests(fn: OpenSmtpFn | null): void {
  openSmtpConnectionImpl = fn ?? openSmtpConnection
}

async function smtpAuthLogin(
  session: SmtpSession,
  username: string,
  password: string,
): Promise<void> {
  await session.writeLine('AUTH LOGIN')
  await session.expect([334], 'SMTP AUTH LOGIN')
  await session.writeLine(encodeBase64(username))
  await session.expect([334], 'SMTP AUTH username')
  await session.writeLine(encodeBase64(password))
  await session.expect([235], 'SMTP AUTH password')
}

async function smtpAuthXoauth2(
  session: SmtpSession,
  username: string,
  accessToken: string,
): Promise<void> {
  const sasl = buildXoauth2SaslString(username, accessToken)
  await session.writeLine(`AUTH XOAUTH2 ${sasl}`)
  await session.expect([235], 'SMTP AUTH XOAUTH2')
}

function resolveSmtpAuth(options: SmtpSendOptions): SmtpAuth | null {
  if (options.auth) return options.auth
  if (options.username || options.password) {
    if (!options.username || !options.password) {
      throw new SmtpSendError(
        'smtp_auth_incomplete',
        'SMTP username and password must both be configured',
        'auth',
      )
    }
    return {
      type: 'password',
      username: options.username,
      password: options.password,
    }
  }
  return null
}

export type SmtpProbeOptions = {
  host: string
  port: number
  security: SmtpSecurity
  auth: SmtpAuth
  /** Trusted infrastructure only; never set for user-supplied mailbox hosts. */
  allowPrivateHost?: boolean
  connectTimeoutMs?: number
  commandTimeoutMs?: number
}

const SMTP_PROBE_TIMEOUT_MS = 20_000

/** Map SMTP probe failures to stable error codes (incl. M365 tenant SMTP disabled). */
export function classifySmtpProbeError(error: unknown): SmtpSendError {
  if (error instanceof SmtpSendError) {
    const text = error.message
    if (/smtpclientauthentication is disabled|smtp_auth_disabled/i.test(text)) {
      return new SmtpSendError(
        'smtp_auth_disabled',
        text,
        error.step ?? 'auth',
      )
    }
    if (
      error.code === 'smtp_protocol_error' &&
      /AUTH/i.test(error.step ?? '') &&
      /\b535\b/.test(text)
    ) {
      return new SmtpSendError('smtp_auth_failed', text, error.step ?? 'auth')
    }
    return error
  }
  if (error instanceof ImapSyncError) {
    if (error.code === 'imap_host_blocked') {
      return new SmtpSendError('smtp_host_blocked', error.message, 'connect')
    }
    if (error.code === 'timeout') {
      return new SmtpSendError(
        'timeout',
        error.message,
        error.step ?? 'connect',
      )
    }
    if (error.code === 'imap_tls_failed') {
      return new SmtpSendError('smtp_tls_failed', error.message, 'connect')
    }
    return new SmtpSendError(
      'smtp_connection_failed',
      error.message,
      'connect',
    )
  }
  const message = error instanceof Error ? error.message : 'SMTP probe failed'
  if (/smtpclientauthentication is disabled/i.test(message)) {
    return new SmtpSendError('smtp_auth_disabled', message, 'auth')
  }
  if (/timed?\s*out|aborted|abort/i.test(message)) {
    return new SmtpSendError('timeout', message, 'connect')
  }
  if (/tls|certificate|ssl/i.test(message)) {
    return new SmtpSendError('smtp_tls_failed', message, 'connect')
  }
  return new SmtpSendError('smtp_connection_failed', message, 'connect')
}

/**
 * Live SMTP probe: connect + EHLO + AUTH (LOGIN or XOAUTH2) + QUIT.
 * Does not send mail (no MAIL FROM / RCPT / DATA).
 */
export async function probeSmtp(options: SmtpProbeOptions): Promise<void> {
  const host = options.host.trim()
  if (!host) {
    throw new SmtpSendError(
      'smtp_host_missing',
      'SMTP host is empty',
      'connect',
    )
  }

  if (isSyntheticSmtpHost(host)) {
    return
  }

  const connectTimeoutMs = options.connectTimeoutMs ?? SMTP_CONNECT_TIMEOUT_MS
  const commandTimeoutMs = options.commandTimeoutMs ?? SMTP_COMMAND_TIMEOUT_MS
  const overallTimeoutMs = SMTP_PROBE_TIMEOUT_MS

  const run = async () => {
    const session = await openSmtpConnectionImpl(
      host,
      options.port,
      options.security,
      connectTimeoutMs,
      commandTimeoutMs,
      options.allowPrivateHost,
    )
    try {
      await session.writeLine('EHLO crm.local')
      await session.expect([250], 'SMTP EHLO')
      if (options.auth.type === 'password') {
        await smtpAuthLogin(
          session,
          options.auth.username,
          options.auth.password,
        )
      } else {
        await smtpAuthXoauth2(
          session,
          options.auth.username,
          options.auth.accessToken,
        )
      }
      await session.writeLine('QUIT')
      try {
        await session.readReply('SMTP QUIT')
      } catch {
        // servers often close after QUIT
      }
    } finally {
      session.close()
    }
  }

  try {
    await withImapTimeout(run(), overallTimeoutMs, 'SMTP probe')
  } catch (error) {
    throw classifySmtpProbeError(error)
  }
}

/**
 * Deliver one message via SMTP. Synthetic `*.example.test` hosts short-circuit
 * without opening a socket (staging/Deno proofs).
 */
export async function sendSmtpMail(
  options: SmtpSendOptions,
): Promise<SmtpSendResult> {
  const host = options.host.trim()
  if (!host) {
    throw new SmtpSendError(
      'smtp_host_missing',
      'SMTP host is empty',
      'connect',
    )
  }

  const envelopeFrom = envelopeAddress(options.from)
  const toList = Array.isArray(options.to) ? options.to : [options.to]
  const rawRecipients = [...toList, ...(options.cc ?? [])]
  const envelopeRecipients: string[] = []
  const seenRecipients = new Set<string>()
  for (const raw of rawRecipients) {
    const addr = envelopeAddress(raw)
    const lower = addr.toLowerCase()
    if (seenRecipients.has(lower)) continue
    seenRecipients.add(lower)
    envelopeRecipients.push(addr)
  }
  if (envelopeRecipients.length === 0) {
    throw new SmtpSendError(
      'smtp_address_invalid',
      'At least one recipient is required',
      'envelope',
    )
  }
  const mime = buildMimeMessage({
    from: options.from,
    to: options.to,
    cc: options.cc,
    replyTo: options.replyTo,
    autoSubmitted: options.autoSubmitted,
    subject: options.subject,
    bodyText: options.bodyText,
    bodyHtml: options.bodyHtml,
    attachments: options.attachments,
    messageId: options.messageId,
    inReplyTo: options.inReplyTo,
    references: options.references,
  })

  if (isSyntheticSmtpHost(host)) {
    return { message_id: options.messageId, synthetic: true }
  }

  const connectTimeoutMs = options.connectTimeoutMs ?? SMTP_CONNECT_TIMEOUT_MS
  const commandTimeoutMs = options.commandTimeoutMs ?? SMTP_COMMAND_TIMEOUT_MS
  const session = await openSmtpConnectionImpl(
    host,
    options.port,
    options.security,
    connectTimeoutMs,
    commandTimeoutMs,
    options.allowPrivateHost,
  )

  try {
    await session.writeLine('EHLO crm.local')
    await session.expect([250], 'SMTP EHLO')
    const auth = resolveSmtpAuth(options)
    if (auth?.type === 'password') {
      await smtpAuthLogin(session, auth.username, auth.password)
    } else if (auth?.type === 'xoauth2') {
      await smtpAuthXoauth2(session, auth.username, auth.accessToken)
    }

    await session.writeLine(`MAIL FROM:<${envelopeFrom}>`)
    await session.expect([250], 'SMTP MAIL FROM')
    for (const rcpt of envelopeRecipients) {
      await session.writeLine(`RCPT TO:<${rcpt}>`)
      await session.expect([250, 251], 'SMTP RCPT TO')
    }
    await session.writeLine('DATA')
    await session.expect([354], 'SMTP DATA')

    await session.writeRaw(mime)
    await session.writeLine('.')
    await session.expect([250], 'SMTP DATA end')
    await session.writeLine('QUIT')
    try {
      await session.readReply('SMTP QUIT')
    } catch {
      // servers often close after QUIT
    }
    return { message_id: options.messageId, synthetic: false }
  } catch (error) {
    if (error instanceof SmtpSendError) throw error
    const message = error instanceof Error ? error.message : 'smtp send failed'
    throw new SmtpSendError('smtp_send_failed', message, 'send')
  } finally {
    session.close()
  }
}
