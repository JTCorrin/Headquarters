import { assertEquals, assertNotEquals } from 'jsr:@std/assert@1'
import { PDFDict, PDFDocument, PDFName } from 'npm:pdf-lib@1.17.1'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  renderInvoiceEmailTemplates,
  sendInvoiceDocumentEmail,
} from '../_shared/invoice-document-mail.ts'
import { buildInvoicePdfBytes } from '../_shared/invoice-pdf.ts'
import { buildMimeMessage, SmtpSendError, type SmtpSendOptions } from '../_shared/smtp-outbound.ts'
import { validateOrgInvoiceEmailBody } from './org-invoice-email.ts'
import { ApiError } from './http.ts'

function fakeServiceWithCredentials(overrides: Record<string, unknown> = {}): SupabaseClient {
  return {
    rpc(name: string) {
      if (name === 'read_org_invoice_email_credentials') {
        return Promise.resolve({
          data: {
            id: '11111111-1111-4111-8111-111111111111',
            from_address: 'billing@hq.test',
            from_name: 'HQ Billing',
            reply_to: 'reply@hq.test',
            smtp_host: 'smtp.hq.test',
            smtp_port: 465,
            smtp_security: 'tls',
            username: 'billing@hq.test',
            password: 'secret-password',
            status: 'active',
            subject_template: 'Invoice {{invoice_number}} from {{org_name}}',
            body_template: 'Hello {{client_name}}, total {{total}}, due {{due_on}}',
            copy_enabled: false,
            copy_recipients: [],
            copy_subject_template:
              'Copy: Invoice {{invoice_number}} for {{client_name}} ({{org_name}})',
            copy_body_template:
              'Copy of {{invoice_number}} issued {{issue_on}}, due {{due_on}}, total {{total}}.',
            ...overrides,
          },
          error: null,
        })
      }
      return Promise.resolve({ data: null, error: null })
    },
  } as unknown as SupabaseClient
}

Deno.test('renderInvoiceEmailTemplates replaces placeholders including issue_on', () => {
  const result = renderInvoiceEmailTemplates(
    'Invoice {{invoice_number}} from {{org_name}}',
    'Hello {{client_name}}, issued {{issue_on}}, total {{total}}, due {{due_on}}',
    {
      invoice_number: 'INV-9',
      org_name: 'Acme',
      client_name: 'Client Co',
      issue_on: '2026-08-01',
      total: '£10.00',
      due_on: '2026-09-01',
    },
  )
  assertEquals(result.subject, 'Invoice INV-9 from Acme')
  assertEquals(
    result.body,
    'Hello Client Co, issued 2026-08-01, total £10.00, due 2026-09-01',
  )
})

const invoice = {
  kind: 'invoice' as const,
  orgName: 'Acme',
  orgAddressLines: ['Acme Ltd', 'London', 'Tax ID GB123'],
  documentNumber: 'INV-1',
  partyLabel: 'Bill to',
  partyName: 'Client Co',
  attentionLine: 'Attn: Ada',
  issueDate: '2026-08-01',
  dueOn: '2026-08-31',
  status: 'sent',
  currency: 'GBP',
  lines: [{
    id: '1',
    description: 'Retainer',
    qty: '1',
    unitPrice: '100',
    total: '120',
  }],
  totals: {
    subtotalCents: 10000,
    discountCents: 0,
    taxCents: 2000,
    totalCents: 12000,
  },
}

Deno.test('invoice MIME attachment round-trips the branded pdfmake output byte for byte', async () => {
  const logo =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVQI12NkYPjPwMDAxMDAwMDAAAALHwED2a6qXwAAAABJRU5ErkJggg=='
  const bytes = await buildInvoicePdfBytes({
    ...invoice,
    orgLogoDataUrl: logo,
  })
  const mime = buildMimeMessage({
    from: 'sender@example.test',
    to: 'client@example.test',
    subject: 'Invoice INV-1',
    messageId: 'inv-1@example.test',
    bodyText: 'Invoice attached.',
    attachments: [{
      filename: 'INV-1.pdf',
      contentType: 'application/pdf',
      bytes,
    }],
  })
  const encoded = mime.split(
    'Content-Disposition: attachment; filename="INV-1.pdf"\r\n\r\n',
  )[1].split('\r\n--')[0]
  const decoded = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
  assertEquals(decoded, bytes)
  const pdf = await PDFDocument.load(decoded)
  assertEquals(pdf.getCreator(), 'pdfmake')
  assertEquals(pdf.getPageCount(), 1)
  assertEquals(
    pdf.getPage(0).node.Resources()?.lookup(PDFName.of('XObject'), PDFDict).keys().length,
    1,
  )
})

Deno.test('invoice PDF renders discounted lines and continues across pages', async () => {
  const bytes = await buildInvoicePdfBytes({
    ...invoice,
    lines: Array.from({ length: 60 }, (_, i) => ({
      id: String(i),
      description: `Item ${i + 1}`,
      qty: '1',
      unitPrice: '10',
      discountPercent: 10,
      total: '9',
    })),
    totals: {
      subtotalCents: 54000,
      discountCents: 0,
      taxCents: 0,
      totalCents: 54000,
    },
  })
  const pdf = await PDFDocument.load(bytes)
  assertEquals(pdf.getPageCount() >= 3, true)
})

Deno.test('sendInvoiceDocumentEmail sends separate third-party copy emails when enabled', async () => {
  const sentMessages: SmtpSendOptions[] = []
  const pdfBytes = new Uint8Array([37, 80, 68, 70, 45])

  const result = await sendInvoiceDocumentEmail({
    service: fakeServiceWithCredentials({
      copy_enabled: true,
      copy_recipients: ['accountant@firm.test', 'books@firm.test'],
    }),
    orgId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    toAddresses: ['client@acme.test'],
    invoiceNumber: 'INV-42',
    clientName: 'Acme Ltd',
    totalLabel: '£120.00',
    issueOn: '2026-08-01',
    dueOn: '2026-08-31',
    orgName: 'HQ Ltd',
    pdfBytes,
    pdfFilename: 'invoice-INV-42.pdf',
    sendMail: (options) => {
      sentMessages.push(options)
      return Promise.resolve({ message_id: options.messageId, synthetic: true })
    },
  })

  assertEquals(result.recipients, ['client@acme.test'])
  assertEquals(result.copy_delivery.attempted, true)
  assertEquals(result.copy_delivery.recipients, ['accountant@firm.test', 'books@firm.test'])
  assertEquals(result.copy_delivery.failed, [])
  assertEquals(sentMessages.length, 3)

  // Client message is distinct from accountant copy messages
  assertEquals(sentMessages[0].to, 'client@acme.test')
  assertEquals(sentMessages[0].subject, 'Invoice INV-42 from HQ Ltd')

  assertEquals(sentMessages[1].to, 'accountant@firm.test')
  assertEquals(sentMessages[1].subject, 'Copy: Invoice INV-42 for Acme Ltd (HQ Ltd)')
  assertEquals(
    sentMessages[1].bodyText,
    'Copy of INV-42 issued 2026-08-01, due 2026-08-31, total £120.00.',
  )
  assertEquals(sentMessages[1].attachments?.[0]?.filename, 'invoice-INV-42.pdf')
  assertNotEquals(sentMessages[0].messageId, sentMessages[1].messageId)
})

Deno.test('sendInvoiceDocumentEmail does not send copies when copy_enabled is false', async () => {
  const sentMessages: SmtpSendOptions[] = []
  const result = await sendInvoiceDocumentEmail({
    service: fakeServiceWithCredentials({
      copy_enabled: false,
      copy_recipients: ['accountant@firm.test'],
    }),
    orgId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    toAddresses: ['client@acme.test'],
    invoiceNumber: 'INV-43',
    clientName: 'Acme Ltd',
    totalLabel: '£120.00',
    issueOn: '2026-08-01',
    dueOn: '2026-08-31',
    orgName: 'HQ Ltd',
    pdfBytes: new Uint8Array([37, 80, 68, 70, 45]),
    pdfFilename: 'invoice-INV-43.pdf',
    sendMail: (options) => {
      sentMessages.push(options)
      return Promise.resolve({ message_id: options.messageId, synthetic: true })
    },
  })

  assertEquals(sentMessages.length, 1)
  assertEquals(result.copy_delivery.attempted, false)
  assertEquals(result.copy_delivery.recipients, [])
})

Deno.test('third-party copy SMTP failure does not fail primary invoice send', async () => {
  const result = await sendInvoiceDocumentEmail({
    service: fakeServiceWithCredentials({
      copy_enabled: true,
      copy_recipients: ['bad@firm.test', 'good@firm.test'],
    }),
    orgId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    toAddresses: ['client@acme.test'],
    invoiceNumber: 'INV-44',
    clientName: 'Acme Ltd',
    totalLabel: '£120.00',
    issueOn: '2026-08-01',
    dueOn: '2026-08-31',
    orgName: 'HQ Ltd',
    pdfBytes: new Uint8Array([37, 80, 68, 70, 45]),
    pdfFilename: 'invoice-INV-44.pdf',
    sendMail: (options) => {
      if (options.to === 'bad@firm.test') {
        return Promise.reject(new SmtpSendError('smtp_rejected', 'Mailbox rejected'))
      }
      return Promise.resolve({ message_id: options.messageId, synthetic: true })
    },
  })

  assertEquals(result.recipients, ['client@acme.test'])
  assertEquals(result.copy_delivery.attempted, true)
  assertEquals(result.copy_delivery.recipients, ['good@firm.test'])
  assertEquals(result.copy_delivery.failed, [
    { recipient: 'bad@firm.test', code: 'smtp_rejected', message: 'Mailbox rejected' },
  ])
})

Deno.test('validateOrgInvoiceEmailBody validates copy settings', () => {
  const base = {
    from_address: 'billing@hq.test',
    smtp_host: 'smtp.hq.test',
    smtp_port: 465,
    smtp_security: 'tls',
    username: 'billing@hq.test',
  }

  const valid = validateOrgInvoiceEmailBody({
    ...base,
    copy_enabled: true,
    copy_recipients: [' Accountant@Firm.Test ', 'accountant@firm.test'],
    copy_subject_template: 'Copy {{invoice_number}}',
    copy_body_template: 'Attached copy',
  })
  assertEquals(valid.copy_enabled, true)
  assertEquals(valid.copy_recipients, ['accountant@firm.test'])

  let caught: unknown
  try {
    validateOrgInvoiceEmailBody({ ...base, copy_enabled: true, copy_recipients: [] })
  } catch (e) {
    caught = e
  }
  assertEquals(caught instanceof ApiError, true)
  assertEquals((caught as ApiError).status, 422)
})
