import { assertEquals, assertRejects, assertThrows } from 'jsr:@std/assert@1'
import { ApiError } from './http.ts'
import { handleInvoices } from './invoices.ts'
import { callTool } from './mcp.ts'
import { callExtendedTool } from './mcp-extended.ts'
import { type OpenSmtpFn, setOpenSmtpConnectionForTests } from '../_shared/smtp-outbound.ts'

const ORG_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const INVOICE_ID = '33333333-3333-4444-8555-666666666666'
const CONTACT_ID = '44444444-4444-4555-8666-777777777777'

type Row = Record<string, unknown>

function invoiceDoc(overrides: Row = {}) {
  return {
    invoice: {
      id: INVOICE_ID,
      org_id: ORG_ID,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      created_by: null,
      updated_by: null,
      deleted_at: null,
      version: 1,
      number: 'INV-1',
      client_id: '55555555-5555-4666-8777-888888888888',
      contact_id: CONTACT_ID,
      quote_id: null,
      owner_membership_id: null,
      source: 'manual',
      recurring_run_id: null,
      billing_period_start: null,
      billing_period_end: null,
      status: 'draft',
      currency: 'GBP',
      issue_on: '2026-03-01',
      due_on: '2026-03-31',
      purchase_order_number: null,
      subtotal_cents: 10000,
      discount_cents: 0,
      tax_cents: 2000,
      total_cents: 12000,
      paid_cents: 0,
      balance_due_cents: 12000,
      party_snapshot: { client: { name: 'Acme' } },
      payment_terms: null,
      notes: null,
      internal_notes: null,
      sent_at: null,
      viewed_at: null,
      paid_at: null,
      voided_at: null,
      void_reason: null,
      ...overrides,
    },
    lines: [
      {
        id: '66666666-6666-4777-8888-999999999999',
        description: 'Retainer',
        quantity: 1,
        unit_price_cents: 10000,
        sku_snapshot: 'RET-1',
        discount_percent: 0,
        total_cents: 10000,
        position: 0,
      },
    ],
    recipients: [{ contact_id: CONTACT_ID, position: 0 }],
  }
}

function sentEnvelope() {
  const doc = invoiceDoc({ status: 'sent', version: 2, sent_at: '2026-03-02T00:00:00Z' })
  return {
    replay: false,
    response_status: 200,
    response_body: { data: { ...doc.invoice, lines: doc.lines, recipients: doc.recipients } },
    response_headers: { etag: '"2"' },
  }
}

class QueryStub {
  constructor(
    private readonly result: { data: unknown; error: unknown },
  ) {}
  select() {
    return this
  }
  eq() {
    return this
  }
  in() {
    return this
  }
  is() {
    return this
  }
  order() {
    return this
  }
  maybeSingle() {
    return Promise.resolve(this.result)
  }
  then<T>(onFulfilled: (value: { data: unknown; error: unknown }) => T): Promise<T> {
    return Promise.resolve(onFulfilled(this.result))
  }
}

function makeDb(opts: {
  document?: Row
  recipients?: Row[]
  contacts?: Row[]
  markSent?: () => { data: unknown; error: unknown }
}) {
  const rpcCalls: Array<{ name: string; args: Row }> = []
  const tables: string[] = []
  const db = {
    from(table: string) {
      tables.push(table)
      if (table === 'invoice_recipients') {
        return new QueryStub({ data: opts.recipients ?? [], error: null })
      }
      if (table === 'contacts') {
        return new QueryStub({ data: opts.contacts ?? [], error: null })
      }
      if (table === 'organisations') {
        return new QueryStub({ data: { name: 'HQ', legal_name: 'HQ Ltd' }, error: null })
      }
      if (table === 'clients') {
        return new QueryStub({ data: { name: 'Acme' }, error: null })
      }
      return new QueryStub({ data: null, error: null })
    },
    rpc(name: string, args: Row) {
      rpcCalls.push({ name, args })
      if (name === 'get_invoice_document') {
        return Promise.resolve({
          data: opts.document ?? invoiceDoc(),
          error: null,
        })
      }
      if (name === 'send_invoice_idempotent') {
        return Promise.resolve(
          opts.markSent?.() ?? { data: sentEnvelope(), error: null },
        )
      }
      return Promise.resolve({ data: null, error: null })
    },
  }
  return {
    db: db as unknown as Parameters<typeof handleInvoices>[1],
    rpcCalls,
    tables,
  }
}

function call(
  db: Parameters<typeof handleInvoices>[1],
  method: string,
  path: string,
  init: { body?: unknown; headers?: Record<string, string> } = {},
) {
  const headers = new Headers({
    'if-match': '"1"',
    'idempotency-key': 'test-key-1',
    ...(init.headers ?? {}),
  })
  let body: string | undefined
  if (init.body !== undefined) {
    headers.set('content-type', 'application/json')
    body = JSON.stringify(init.body)
  }
  const req = new Request(`https://example.test${path}`, { method, headers, body })
  return handleInvoices(req, db, path, ORG_ID, 'req-inv', null)
}

Deno.test('mark-sent calls send_invoice_idempotent and does not query recipients', async () => {
  const { db, rpcCalls, tables } = makeDb({})
  const res = await call(db, 'POST', `/api/v1/invoices/${INVOICE_ID}/mark-sent`, {
    body: {},
  })
  assertEquals(res.status, 200)
  assertEquals(
    rpcCalls.some((c) => c.name === 'send_invoice_idempotent'),
    true,
  )
  assertEquals(
    rpcCalls.find((c) => c.name === 'send_invoice_idempotent')?.args.p_route,
    `/api/v1/invoices/${INVOICE_ID}/mark-sent`,
  )
  assertEquals(tables.includes('invoice_recipients'), false)
})

Deno.test('send without recipient emails fails with 422 and does not mark sent', async () => {
  const { db, rpcCalls } = makeDb({
    recipients: [{ contact_id: CONTACT_ID, position: 0 }],
    contacts: [{ id: CONTACT_ID, primary_email: null }],
  })
  const err = await assertRejects(
    () => call(db, 'POST', `/api/v1/invoices/${INVOICE_ID}/send`, { body: {} }),
    ApiError,
  )
  assertEquals(err.status, 422)
  assertEquals(
    rpcCalls.some((c) => c.name === 'send_invoice_idempotent'),
    false,
  )
})

Deno.test('send with no recipients fails before mark-sent', async () => {
  const { db, rpcCalls } = makeDb({ recipients: [] })
  const err = await assertRejects(
    () => call(db, 'POST', `/api/v1/invoices/${INVOICE_ID}/send`, { body: {} }),
    ApiError,
  )
  assertEquals(err.status, 422)
  assertEquals(err.message.includes('recipient'), true)
  assertEquals(
    rpcCalls.some((c) => c.name === 'send_invoice_idempotent'),
    false,
  )
})

Deno.test('MCP send_invoice replays a completed send using the API key actor without re-emailing', async () => {
  const userId = crypto.randomUUID()
  const { db, rpcCalls, tables } = makeDb({
    document: invoiceDoc({ status: 'sent', version: 2 }),
    markSent: () => ({ data: { ...sentEnvelope(), replay: true }, error: null }),
  })
  const result = await callTool(
    {
      db,
      orgId: ORG_ID,
      membership: { id: crypto.randomUUID(), role: 'member' },
      userId,
      actorType: 'api_key',
      apiKeyId: crypto.randomUUID(),
    },
    'send_invoice',
    { id: INVOICE_ID, version: 1, idempotency_key: 'repeat-send' },
    'test',
  )
  assertEquals(result.isError, false)
  assertEquals(rpcCalls.map(({ name, args }) => [name, args.p_actor_id]), [
    ['get_invoice_document', userId],
    ['send_invoice_idempotent', userId],
  ])
  assertEquals(rpcCalls[1].args.p_route, `/api/v1/invoices/${INVOICE_ID}/send`)
  assertEquals(tables, [])
})

Deno.test('MCP draft deletion checks permissions and version and never voids', async () => {
  const { db, rpcCalls } = makeDb({})
  const auth = {
    db,
    orgId: ORG_ID,
    membership: { id: crypto.randomUUID(), role: 'member' as const },
    userId: crypto.randomUUID(),
    actorType: 'user' as const,
    apiKeyId: null,
  }
  const args = { id: INVOICE_ID, version: 1 }
  const tool = 'delete_invoice_draft'
  await assertRejects(
    () => callTool({ ...auth, actorType: 'api_key' }, tool, args, 'test'),
    ApiError,
  )
  for (const role of ['readonly', 'billing'] as const) {
    await assertRejects(
      () => callTool({ ...auth, membership: { ...auth.membership, role } }, tool, args, 'test'),
      ApiError,
    )
  }
  assertEquals(rpcCalls, [])
  await assertRejects(
    () => callTool(auth, tool, { ...args, version: 2 }, 'test'),
    ApiError,
    'version',
  )
  const result = await callTool(auth, tool, args, 'test')
  assertEquals(result.structuredContent, { data: { id: INVOICE_ID, deleted: true } })
  assertEquals(rpcCalls.map(({ name }) => name), [
    'get_invoice_document',
    'get_invoice_document',
    'soft_delete_invoice_draft',
  ])
  assertEquals(rpcCalls[2].args, {
    p_invoice_id: INVOICE_ID,
    p_org_id: ORG_ID,
    p_expected_version: 1,
  })
})

Deno.test('unknown invoice action path 404s', () => {
  const { db } = makeDb({})
  const err = assertThrows(
    () => {
      void call(db, 'POST', `/api/v1/invoices/${INVOICE_ID}/activate`, { body: {} })
    },
    ApiError,
  )
  assertEquals(err.status, 404)
})

Deno.test('get_invoice_pdf returns a copy without saved email addresses or a status change', async () => {
  const { db, rpcCalls } = makeDb({ document: invoiceDoc({ status: 'paid', version: 5 }) })
  const auth = {
    db,
    orgId: ORG_ID,
    userId: crypto.randomUUID(),
    membership: { id: crypto.randomUUID(), role: 'member' as const },
    actorType: 'user' as const,
    apiKeyId: null,
  }
  const result = await callTool(
    auth,
    'get_invoice_pdf',
    { id: INVOICE_ID, include_content: true },
    'req',
  )
  const ref = { id: INVOICE_ID, version: 5, number: 'INV-1' }
  const metadata = result.structuredContent as Record<string, unknown>
  assertEquals(metadata.status, 'paid')
  assertEquals(metadata.filename, 'invoice-INV-1.pdf')
  assertEquals(metadata.invoice_pdf, ref)
  const [, { resource }] = result.content as Array<{ resource: { mimeType: string; blob: string } }>
  assertEquals(resource.mimeType, 'application/pdf')
  assertEquals(atob(resource.blob).slice(0, 5), '%PDF-')
  assertEquals(atob(resource.blob).length, metadata.size_bytes)

  const email = { to: ['team@example.test'], subject: 'Copy', body_text: 'Attached' }
  for (const bad of [{ ...ref, version: 4 }, { ...ref, number: 'INV-2' }]) {
    const error = await assertRejects(
      () => callTool(auth, 'send_agent_email', { ...email, invoice_pdf: bad }, 'req'),
      ApiError,
    )
    assertEquals(error.status, 412)
  }
  await assertRejects(
    () =>
      callTool(
        auth,
        'send_agent_email',
        { ...email, invoice_pdf: 'https://example.test/a.pdf' },
        'req',
      ),
    ApiError,
  )
  assertEquals(rpcCalls.map((call) => call.name), Array(3).fill('get_invoice_document'))
  assertEquals(rpcCalls[0].args.p_org_id, ORG_ID)
  assertEquals(rpcCalls[0].args.p_invoice_id, INVOICE_ID)
})

Deno.test('get_invoice_pdf requires a user-backed API key and defaults to a compact reference', async () => {
  const { db, rpcCalls } = makeDb({})
  const auth = {
    db,
    orgId: ORG_ID,
    userId: crypto.randomUUID(),
    membership: { id: crypto.randomUUID(), role: 'owner' as const },
    actorType: 'api_key' as const,
    apiKeyId: crypto.randomUUID(),
  }
  const args = { id: INVOICE_ID }
  await assertRejects(
    () => callTool({ ...auth, userId: null }, 'get_invoice_pdf', args, 'req'),
    ApiError,
  )
  const result = await callTool(auth, 'get_invoice_pdf', args, 'req')
  assertEquals((result.content as unknown[]).length, 1)
  assertEquals((result.structuredContent as Record<string, unknown>).status, 'draft')
  assertEquals(rpcCalls.length, 1)
  assertEquals(rpcCalls[0].args.p_actor_id, auth.userId)
})

Deno.test('Agent Email attaches the selected invoice copy only to the requested recipients', async () => {
  const { db, rpcCalls } = makeDb({
    document: invoiceDoc({ status: 'sent', version: 3 }),
    recipients: [{ contact_id: CONTACT_ID, is_billing: true }],
    contacts: [{ id: CONTACT_ID, display_name: 'Billing', primary_email: 'billing@client.test' }],
  })
  const auth = {
    db,
    orgId: ORG_ID,
    userId: crypto.randomUUID(),
    membership: { id: crypto.randomUUID(), role: 'member' as const },
    actorType: 'user' as const,
    apiKeyId: null,
  }
  const get = await callTool(auth, 'get_invoice_pdf', { id: INVOICE_ID }, 'req')
  const { invoice_pdf } = get.structuredContent as Record<string, unknown>
  const args = {
    invoice_pdf,
    to: ['other@client.test'],
    cc: ['me@org.test'],
    subject: 'Copy',
    body_text: 'Attached.',
  }
  const mailService = {
    rpc(name: string) {
      assertEquals(name, 'read_org_agent_email_credentials')
      return Promise.resolve({
        data: {
          id: crypto.randomUUID(),
          org_id: ORG_ID,
          status: 'active',
          email_address: 'agent@org.test',
          smtp_password: 'test',
          smtp_host: 'smtp.mail.test',
          smtp_port: 465,
          smtp_security: 'tls',
        },
        error: null,
      })
    },
    from(table: string) {
      assertEquals(table, 'org_agent_email_runs')
      return {
        insert(row: Row) {
          assertEquals(row.status, 'sent')
          return new QueryStub({ data: { id: crypto.randomUUID() }, error: null })
        },
      }
    },
  } as unknown as typeof db
  const recipients: string[] = []
  const messages: string[] = []
  setOpenSmtpConnectionForTests(() =>
    Promise.resolve({
      writeLine: (line: string) => {
        if (line.startsWith('RCPT TO:')) recipients.push(line)
        return Promise.resolve()
      },
      writeRaw: (message: string) => {
        messages.push(message)
        return Promise.resolve()
      },
      expect: () => Promise.resolve(''),
      readReply: () => Promise.resolve({ code: 221, text: '' }),
      close: () => {},
    } as unknown as Awaited<ReturnType<OpenSmtpFn>>)
  )
  try {
    const result = await callExtendedTool(auth, 'send_agent_email', args, 'req', () => mailService)
    const receipt = result?.structuredContent as Row
    assertEquals(receipt.attachment, 'invoice-INV-1.pdf')
    assertEquals(receipt.invoice_status, 'sent')
    assertEquals(receipt.from, 'agent@org.test')
    assertEquals(receipt.sent, true)
  } finally {
    setOpenSmtpConnectionForTests(null)
  }
  assertEquals(recipients, ['RCPT TO:<other@client.test>', 'RCPT TO:<me@org.test>'])
  assertEquals(messages.length, 1)
  const encoded =
    messages[0].split('Content-Disposition: attachment; filename="invoice-INV-1.pdf"\r\n\r\n')[1]
      .split('\r\n--')[0]
  assertEquals(atob(encoded).slice(0, 5), '%PDF-')
  assertEquals(rpcCalls.map((call) => call.name), ['get_invoice_document', 'get_invoice_document'])
})
