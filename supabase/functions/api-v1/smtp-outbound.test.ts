import { assertEquals, assertRejects, assertThrows } from 'jsr:@std/assert@1'
import {
  buildMimeMessage,
  classifySmtpProbeError,
  envelopeAddress,
  formatMessageIdHeader,
  generateOutboundMessageId,
  isSyntheticSmtpHost,
  type OpenSmtpFn,
  probeSmtp,
  replySubject,
  sendSmtpMail,
  setOpenSmtpConnectionForTests,
  SmtpSendError,
  writeSmtpBytes,
} from '../_shared/smtp-outbound.ts'
import {
  emailComposeIdempotencyPayload,
  emailReplyIdempotencyPayload,
  validateComposeBody,
  validateReplyBody,
} from './email-messages.ts'
import { ApiError } from './http.ts'
import { hashIdempotencyRequest } from './idempotency.ts'

Deno.test('replySubject strips existing Re: prefix once', () => {
  assertEquals(replySubject('Hello'), 'Re: Hello')
  assertEquals(replySubject('Re: Hello'), 'Re: Hello')
  assertEquals(replySubject('RE: re: Hello'), 'Re: Hello')
  assertEquals(replySubject(''), 'Re: (no subject)')
  assertEquals(replySubject(null), 'Re: (no subject)')
})

Deno.test('formatMessageIdHeader and generateOutboundMessageId', () => {
  assertEquals(formatMessageIdHeader('abc@x.test'), '<abc@x.test>')
  assertEquals(formatMessageIdHeader('<abc@x.test>'), '<abc@x.test>')
  const id = generateOutboundMessageId('me@mail.example.test')
  assertEquals(id.startsWith('<crm-outbound-'), true)
  assertEquals(id.endsWith('@mail.example.test>'), true)
})

Deno.test('isSyntheticSmtpHost matches *.example.test', () => {
  assertEquals(isSyntheticSmtpHost('smtp.example.test'), true)
  assertEquals(isSyntheticSmtpHost('mail.example.test'), true)
  assertEquals(isSyntheticSmtpHost('smtp.mailcow.example.com'), false)
})

Deno.test('buildMimeMessage includes reply headers and plain body', () => {
  const mime = buildMimeMessage({
    from: 'me@example.test',
    to: 'peer@example.test',
    subject: 'Re: Hello',
    bodyText: 'Hi there\nLine 2',
    messageId: '<crm-outbound-1@example.test>',
    inReplyTo: 'parent@example.test',
    date: new Date('2026-08-05T12:00:00Z'),
  })
  assertEquals(mime.includes('In-Reply-To: <parent@example.test>'), true)
  assertEquals(mime.includes('References: <parent@example.test>'), true)
  assertEquals(mime.includes('Subject: Re: Hello'), true)
  assertEquals(mime.includes('Hi there\r\nLine 2'), true)
})

Deno.test('validateReplyBody requires body_text and rejects extras', () => {
  assertEquals(validateReplyBody({ body_text: 'hi', body_html: null }), {
    body_text: 'hi',
    body_html: null,
  })
  assertThrows(() => validateReplyBody({ body_text: '  ' }), ApiError)
  assertThrows(
    () => validateReplyBody({ body_text: 'hi', cc: [] }),
    ApiError,
  )
})

Deno.test('validateComposeBody requires subject and body_text', () => {
  assertEquals(
    validateComposeBody({
      to: 'peer@example.test',
      subject: 'Hello',
      body_text: 'hi',
      body_html: null,
    }),
    {
      to: 'peer@example.test',
      subject: 'Hello',
      body_text: 'hi',
      body_html: null,
      allow_external_recipients: false,
    },
  )
  assertEquals(
    validateComposeBody({ subject: 'Hello', body_text: 'hi' }).to,
    null,
  )
  assertEquals(
    validateComposeBody({
      to: 'peer@example.test',
      subject: 'Hello',
      body_text: 'hi',
      allow_external_recipients: true,
    }).allow_external_recipients,
    true,
  )
  assertThrows(
    () => validateComposeBody({ subject: 'Hello', body_text: 'hi', to: 'not-an-email' }),
    ApiError,
  )
  assertThrows(
    () =>
      validateComposeBody({
        subject: 'Hello',
        body_text: 'hi',
        to: 'peer@example.test\u0000',
      }),
    ApiError,
  )
  assertThrows(() => validateComposeBody({ body_text: 'hi' }), ApiError)
  assertThrows(
    () => validateComposeBody({ to: 'a@b.co', subject: 'Hi', body_text: 'x', cc: [] }),
    ApiError,
  )
  assertThrows(
    () =>
      validateComposeBody({
        to: 'a@b.co',
        subject: 'Hi',
        body_text: 'x',
        allow_external_recipients: 'yes',
      }),
    ApiError,
  )
})

Deno.test('email compose idempotency hash is stable for same payload', async () => {
  const id = '11111111-1111-4111-8111-111111111111'
  const body = {
    to: 'peer@example.test',
    subject: 'Hello',
    body_text: 'thanks',
    body_html: null,
  }
  const route = `/api/v1/clients/${id}/email-messages`
  const a = await hashIdempotencyRequest(
    route,
    emailComposeIdempotencyPayload('client', id, body),
  )
  const b = await hashIdempotencyRequest(
    route,
    emailComposeIdempotencyPayload('client', id, body),
  )
  assertEquals(a, b)
  const c = await hashIdempotencyRequest(
    route,
    emailComposeIdempotencyPayload('client', id, { ...body, subject: 'Other' }),
  )
  assertEquals(a === c, false)
})

Deno.test('email reply idempotency hash is stable for same payload', async () => {
  const id = '11111111-1111-4111-8111-111111111111'
  const body = { body_text: 'thanks', body_html: null }
  const route = `/api/v1/email-messages/${id}/reply`
  const a = await hashIdempotencyRequest(route, emailReplyIdempotencyPayload(id, body))
  const b = await hashIdempotencyRequest(route, emailReplyIdempotencyPayload(id, body))
  assertEquals(a, b)
  const c = await hashIdempotencyRequest(
    route,
    emailReplyIdempotencyPayload(id, { body_text: 'other', body_html: null }),
  )
  assertEquals(a === c, false)
})

Deno.test('sendSmtpMail short-circuits synthetic hosts without opening sockets', async () => {
  setOpenSmtpConnectionForTests(() => {
    throw new Error('should not open SMTP for synthetic host')
  })
  try {
    const result = await sendSmtpMail({
      host: 'smtp.example.test',
      port: 587,
      security: 'starttls',
      username: 'me@example.test',
      password: 'secret',
      from: 'me@example.test',
      to: 'peer@example.test',
      subject: 'Re: Hi',
      bodyText: 'hello',
      messageId: '<crm-outbound-synth@example.test>',
    })
    assertEquals(result.synthetic, true)
    assertEquals(result.message_id, '<crm-outbound-synth@example.test>')
  } finally {
    setOpenSmtpConnectionForTests(null)
  }
})

Deno.test('probeSmtp short-circuits synthetic hosts without opening sockets', async () => {
  setOpenSmtpConnectionForTests(() => {
    throw new Error('should not open SMTP for synthetic probe host')
  })
  try {
    await probeSmtp({
      host: 'smtp.example.test',
      port: 587,
      security: 'starttls',
      auth: { type: 'password', username: 'me@example.test', password: 'secret' },
    })
  } finally {
    setOpenSmtpConnectionForTests(null)
  }
})

Deno.test('classifySmtpProbeError maps M365 tenant SMTP disabled', () => {
  const classified = classifySmtpProbeError(
    new SmtpSendError(
      'smtp_protocol_error',
      'SMTP AUTH XOAUTH2 failed: 535 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Tenant.',
      'SMTP AUTH XOAUTH2',
    ),
  )
  assertEquals(classified.code, 'smtp_auth_disabled')
})

Deno.test('classifySmtpProbeError maps AUTH 535 to smtp_auth_failed', () => {
  const classified = classifySmtpProbeError(
    new SmtpSendError(
      'smtp_protocol_error',
      'SMTP AUTH password failed: 535 5.7.8 Username and Password not accepted',
      'SMTP AUTH password',
    ),
  )
  assertEquals(classified.code, 'smtp_auth_failed')
})

Deno.test('buildMimeMessage attaches PDF as multipart/mixed base64', () => {
  const pdf = new TextEncoder().encode('%PDF-1.4 test')
  const mime = buildMimeMessage({
    from: 'billing@example.test',
    to: 'client@example.test',
    subject: 'Invoice INV-1',
    bodyText: 'Please see attached.',
    messageId: '<crm-outbound-inv@example.test>',
    date: new Date('2026-08-14T12:00:00Z'),
    attachments: [
      {
        filename: 'invoice-INV-1.pdf',
        contentType: 'application/pdf',
        bytes: pdf,
      },
    ],
  })
  assertEquals(mime.includes('multipart/mixed'), true)
  assertEquals(mime.includes('Content-Disposition: attachment; filename="invoice-INV-1.pdf"'), true)
  assertEquals(mime.includes('Content-Transfer-Encoding: base64'), true)
  assertEquals(mime.includes('Please see attached.'), true)
})

Deno.test('sendSmtpMail with attachment still short-circuits synthetic hosts', async () => {
  setOpenSmtpConnectionForTests(() => {
    throw new Error('should not open SMTP for synthetic host')
  })
  try {
    const result = await sendSmtpMail({
      host: 'smtp.example.test',
      port: 465,
      security: 'tls',
      username: 'billing@example.test',
      password: 'secret',
      from: 'billing@example.test',
      to: 'client@example.test',
      subject: 'Invoice',
      bodyText: 'attached',
      messageId: '<crm-outbound-attach@example.test>',
      attachments: [
        {
          filename: 'invoice.pdf',
          contentType: 'application/pdf',
          bytes: new Uint8Array([1, 2, 3]),
        },
      ],
    })
    assertEquals(result.synthetic, true)
  } finally {
    setOpenSmtpConnectionForTests(null)
  }
})

Deno.test('envelopeAddress extracts addr-spec from display-name form', () => {
  assertEquals(envelopeAddress('billing@example.test'), 'billing@example.test')
  assertEquals(envelopeAddress('"Acme Billing" <billing@example.test>'), 'billing@example.test')
  assertThrows(() => envelopeAddress('a@b.test>\r\nRCPT TO:<x@y.test'), SmtpSendError)
  assertThrows(() => envelopeAddress('  '), SmtpSendError)
})

Deno.test('buildMimeMessage rejects CR/LF header injection', () => {
  const base = {
    from: 'me@example.test',
    to: 'peer@example.test',
    subject: 'Hi',
    bodyText: 'x',
    messageId: '<id@example.test>',
  }
  assertThrows(
    () => buildMimeMessage({ ...base, to: 'peer@example.test\r\nBcc: victim@example.test' }),
    SmtpSendError,
  )
  assertThrows(
    () => buildMimeMessage({ ...base, inReplyTo: 'a@b\r\nX-Injected: 1' }),
    SmtpSendError,
  )
  const mime = buildMimeMessage({ ...base, subject: 'Hi\r\nBcc: victim@example.test' })
  assertEquals(mime.includes('\r\nBcc:'), false)
})

Deno.test('sendSmtpMail uses bare envelope addresses for display-name From', async () => {
  const written: string[] = []
  const replies = [250, 250, 250, 354, 250, 221]
  setOpenSmtpConnectionForTests(() =>
    Promise.resolve(
      {
        writeLine: (line: string) => {
          written.push(line)
          return Promise.resolve()
        },
        writeRaw: () => Promise.resolve(),
        expect: () => Promise.resolve(''),
        readReply: () => Promise.resolve({ code: replies.shift() ?? 221, text: '' }),
        close: () => {},
      } as unknown as Awaited<ReturnType<OpenSmtpFn>>,
    )
  )
  try {
    await sendSmtpMail({
      host: 'smtp.mail.test',
      port: 587,
      security: 'starttls',
      from: '"Acme" <billing@mail.test>',
      to: 'client@mail.test',
      subject: 'Invoice',
      bodyText: 'attached',
      messageId: '<id@mail.test>',
    })
  } finally {
    setOpenSmtpConnectionForTests(null)
  }
  assertEquals(written.includes('MAIL FROM:<billing@mail.test>'), true)
  assertEquals(written.includes('RCPT TO:<client@mail.test>'), true)
})

Deno.test('sendSmtpMail rejects empty host', async () => {
  await assertRejects(
    () =>
      sendSmtpMail({
        host: '  ',
        port: 587,
        security: 'tls',
        username: 'u',
        password: 'p',
        from: 'a@b.test',
        to: 'c@d.test',
        subject: 'Re: x',
        bodyText: 'body',
        messageId: '<id@test>',
      }),
    SmtpSendError,
  )
})

Deno.test('SMTP sends all bytes on short writes and fails on a stalled socket', async () => {
  const input = new TextEncoder().encode(
    'Subject: Invoice £500\r\n\r\n' + 'x'.repeat(65000),
  )
  const output = new Uint8Array(input.length)
  let offset = 0
  await writeSmtpBytes({
    write(bytes) {
      const chunk = bytes.subarray(0, 1000)
      output.set(chunk, offset)
      offset += chunk.length
      return Promise.resolve(chunk.length)
    },
  }, input)
  assertEquals(output, input)
  await assertRejects(
    () => writeSmtpBytes({ write: () => Promise.resolve(0) }, input),
    SmtpSendError,
    'stalled',
  )
})
