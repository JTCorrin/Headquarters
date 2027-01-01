import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, InvoiceLineRow, InvoiceRow, Json } from '../_shared/database.ts'
import {
  type InvoiceCopyDeliverySummary,
  InvoiceDocumentMailError,
  sendInvoiceDocumentEmail,
} from '../_shared/invoice-document-mail.ts'
import { buildInvoicePdfBytes } from '../_shared/invoice-pdf.ts'
import { dispatchPlaybookTriggersSafe } from '../_shared/playbook-dispatch.ts'
import { serviceRoleDb } from './api-keys.ts'
import {
  ApiError,
  etag,
  isStrictIsoTimestamp,
  jsonBody,
  jsonResponse,
  parseLimit,
  parseUuid,
  parseVersion,
} from './http.ts'
import {
  hashIdempotencyRequest,
  IDEMPOTENCY_KEY_HEADER,
  idempotencyConflictError,
  type IdempotencyEnvelope,
  parseIdempotencyKey,
  sha256Hex,
} from './idempotency.ts'
import { assertJsonSafeLineMoney } from './quotes.ts'
import { type RecipientInput, type RecipientRow, validateRecipientsField } from './recipients.ts'

const INVOICE_SELECT =
  'id,org_id,created_at,updated_at,created_by,updated_by,deleted_at,version,number,client_id,contact_id,quote_id,owner_membership_id,source,recurring_run_id,billing_period_start,billing_period_end,status,currency,issue_on,due_on,purchase_order_number,subtotal_cents,discount_cents,tax_cents,total_cents,paid_cents,balance_due_cents,party_snapshot,payment_terms,notes,internal_notes,sent_at,viewed_at,paid_at,voided_at,void_reason'

const HEADER_WRITABLE = new Set([
  'number',
  'client_id',
  'contact_id',
  'owner_membership_id',
  'currency',
  'issue_on',
  'due_on',
  'purchase_order_number',
  'discount_cents',
  'payment_terms',
  'notes',
  'internal_notes',
  'lines',
  'recipients',
])

const LINE_WRITABLE = new Set([
  'product_id',
  'description',
  'quantity',
  'unit_price_cents',
  'discount_percent',
  'tax_rate_percent',
  'position',
])

type InvoiceStatus = 'draft' | 'partial' | 'paid' | 'sent' | 'void'
const INVOICE_STATUSES: readonly InvoiceStatus[] = ['draft', 'sent', 'partial', 'paid', 'void']

type DatabaseClient = SupabaseClient<Database>

type InvoiceLineInput = {
  product_id?: string | null
  description?: string
  quantity: number
  unit_price_cents?: number
  discount_percent?: number
  tax_rate_percent?: number
  position?: number
}

type InvoiceHeaderInput = {
  client_id?: string
  contact_id?: string | null
  owner_membership_id?: string | null
  currency?: string
  issue_on?: string
  due_on?: string
  purchase_order_number?: string | null
  discount_cents?: number
  payment_terms?: string | null
  notes?: string | null
  internal_notes?: string | null
  recipients?: RecipientInput[]
  number?: string
}

type InvoiceCreate = InvoiceHeaderInput & {
  client_id: string
  currency: string
  lines: InvoiceLineInput[]
}

type InvoiceUpdate = InvoiceHeaderInput & {
  lines?: InvoiceLineInput[]
}

type InvoiceDocument = InvoiceRow & { lines: InvoiceLineRow[]; recipients: RecipientRow[] }

interface InvoiceCursor {
  created_at: string
  id: string
}

interface DatabaseError {
  code?: string
  message?: string
}

function isValidDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const year = Number(value.slice(0, 4))
  const month = Number(value.slice(5, 7))
  const day = Number(value.slice(8, 10))
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

function isSafeNonNegativeInt(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER
}

function hasAtMostFourDecimals(value: number): boolean {
  const scaled = value * 1e4
  return Math.abs(scaled - Math.round(scaled)) < 1e-6
}

function validateInvoiceLine(
  body: Record<string, unknown>,
  index: number,
): InvoiceLineInput {
  const fields: Record<string, string> = {}
  const prefix = `lines.${index}`

  for (const key of Object.keys(body)) {
    if (!LINE_WRITABLE.has(key)) fields[`${prefix}.${key}`] = 'Field is not writable'
  }

  let productId: string | null | undefined
  if ('product_id' in body) {
    const value = body.product_id
    if (value === null) {
      productId = null
    } else if (typeof value !== 'string') {
      fields[`${prefix}.product_id`] = 'Must be a UUID or null'
    } else {
      try {
        productId = parseUuid(value, `${prefix}.product_id`)
      } catch {
        fields[`${prefix}.product_id`] = 'Must be a UUID or null'
      }
    }
  }

  let description: string | undefined
  if ('description' in body) {
    const value = body.description
    if (typeof value !== 'string' || value.trim().length < 1 || value.trim().length > 200) {
      fields[`${prefix}.description`] = 'Must be a string between 1 and 200 characters'
    } else {
      description = value.trim()
    }
  } else if (productId === null || productId === undefined) {
    if (!('product_id' in body) || body.product_id === null) {
      fields[`${prefix}.description`] = 'Required for free-text lines'
    }
  }

  const quantity = body.quantity
  if (
    typeof quantity !== 'number' ||
    !Number.isFinite(quantity) ||
    quantity <= 0 ||
    !hasAtMostFourDecimals(quantity) ||
    quantity >= 1e10
  ) {
    fields[`${prefix}.quantity`] = 'Must be a positive numeric(14,4) value'
  }

  let unitPrice: number | undefined
  if ('unit_price_cents' in body) {
    const value = body.unit_price_cents
    if (typeof value !== 'number' || !isSafeNonNegativeInt(value)) {
      fields[`${prefix}.unit_price_cents`] = 'Must be a non-negative integer'
    } else {
      unitPrice = value
    }
  } else if (productId === null || !('product_id' in body)) {
    fields[`${prefix}.unit_price_cents`] = 'Required for free-text lines'
  }

  if (
    typeof quantity === 'number' &&
    unitPrice !== undefined &&
    !assertJsonSafeLineMoney(quantity, unitPrice)
  ) {
    fields[`${prefix}.unit_price_cents`] =
      'quantity × unit_price_cents exceeds JSON-safe integer range'
  }

  let discountPercent = 0
  if ('discount_percent' in body) {
    const value = body.discount_percent
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < 0 ||
      value > 100 ||
      !hasAtMostFourDecimals(value)
    ) {
      fields[`${prefix}.discount_percent`] = 'Must be a number between 0 and 100'
    } else {
      discountPercent = value
    }
  }

  // When omitted, RPC inherits product tax then org default (explicit 0 stays zero-rated).
  let taxRate: number | undefined
  if ('tax_rate_percent' in body) {
    const value = body.tax_rate_percent
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < 0 ||
      value > 100 ||
      !hasAtMostFourDecimals(value)
    ) {
      fields[`${prefix}.tax_rate_percent`] = 'Must be a number between 0 and 100'
    } else {
      taxRate = value
    }
  }

  let position: number | undefined
  if ('position' in body) {
    const value = body.position
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      fields[`${prefix}.position`] = 'Must be a non-negative integer'
    } else {
      position = value
    }
  }

  if (Object.keys(fields).length > 0) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Invoice line validation failed', fields)
  }

  return {
    quantity: quantity as number,
    discount_percent: discountPercent,
    ...(productId !== undefined ? { product_id: productId } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(unitPrice !== undefined ? { unit_price_cents: unitPrice } : {}),
    ...(taxRate !== undefined ? { tax_rate_percent: taxRate } : {}),
    ...(position !== undefined ? { position } : {}),
  }
}

function validateLines(value: unknown): InvoiceLineInput[] {
  if (!Array.isArray(value)) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Invoice validation failed', {
      lines: 'Must be an array',
    })
  }
  if (value.length > 200) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Invoice validation failed', {
      lines: 'Must not exceed 200 lines',
    })
  }
  return value.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'Invoice validation failed', {
        [`lines.${index}`]: 'Must be an object',
      })
    }
    return validateInvoiceLine(item as Record<string, unknown>, index)
  })
}

export function validateInvoiceBody(
  body: Record<string, unknown>,
  partial: false,
  options?: { defaultCurrency?: string },
): InvoiceCreate
export function validateInvoiceBody(
  body: Record<string, unknown>,
  partial: true,
  options?: { defaultCurrency?: string },
): InvoiceUpdate
export function validateInvoiceBody(
  body: Record<string, unknown>,
  partial: boolean,
  options: { defaultCurrency?: string } = {},
): InvoiceCreate | InvoiceUpdate {
  const fields: Record<string, string> = {}
  const output: InvoiceUpdate = {}
  const defaultCurrency = options.defaultCurrency ?? 'GBP'

  for (const key of Object.keys(body)) {
    if (HEADER_WRITABLE.has(key)) continue
    fields[key] = 'Field is not writable'
  }

  if ('number' in body) {
    const value = body.number
    if (typeof value !== 'string' || value.trim().length < 1 || value.trim().length > 64) {
      fields.number = 'Must be a string between 1 and 64 characters'
    } else {
      output.number = value.trim()
    }
  }

  if (!partial || 'client_id' in body) {
    const value = body.client_id
    if (value === null || typeof value !== 'string') {
      fields.client_id = 'Must be a UUID'
    } else {
      try {
        output.client_id = parseUuid(value, 'client_id')
      } catch {
        fields.client_id = 'Must be a UUID'
      }
    }
  }

  for (const field of ['contact_id', 'owner_membership_id'] as const) {
    if (!(field in body)) continue
    const value = body[field]
    if (value === null) {
      output[field] = null
    } else if (typeof value !== 'string') {
      fields[field] = 'Must be a UUID or null'
    } else {
      try {
        output[field] = parseUuid(value, field)
      } catch {
        fields[field] = 'Must be a UUID or null'
      }
    }
  }

  if (!partial || 'currency' in body) {
    const value = !partial ? (body.currency ?? defaultCurrency) : body.currency
    if (typeof value !== 'string' || !/^[A-Za-z]{3}$/.test(value)) {
      fields.currency = 'Must be a 3-letter ISO currency code'
    } else {
      output.currency = value.toUpperCase()
    }
  }

  if ('issue_on' in body) {
    const value = body.issue_on
    if (typeof value !== 'string' || !isValidDateOnly(value)) {
      fields.issue_on = 'Must be a YYYY-MM-DD date'
    } else {
      output.issue_on = value
    }
  }

  if ('due_on' in body) {
    const value = body.due_on
    if (typeof value !== 'string' || !isValidDateOnly(value)) {
      fields.due_on = 'Must be a YYYY-MM-DD date'
    } else {
      output.due_on = value
    }
  }

  if ('purchase_order_number' in body) {
    const value = body.purchase_order_number
    if (value !== null && typeof value !== 'string') {
      fields.purchase_order_number = 'Must be a string or null'
    } else if (typeof value === 'string' && value.trim().length > 200) {
      fields.purchase_order_number = 'Must not exceed 200 characters'
    } else {
      output.purchase_order_number = typeof value === 'string' ? value.trim() || null : null
    }
  }

  if ('discount_cents' in body) {
    const value = body.discount_cents
    if (typeof value !== 'number' || !isSafeNonNegativeInt(value)) {
      fields.discount_cents = 'Must be a non-negative integer'
    } else {
      output.discount_cents = value
    }
  }

  for (const field of ['payment_terms', 'notes', 'internal_notes'] as const) {
    if (!(field in body)) continue
    const value = body[field]
    const limit = 20_000
    if (value !== null && typeof value !== 'string') {
      fields[field] = 'Must be a string or null'
    } else if (typeof value === 'string' && value.trim().length > limit) {
      fields[field] = `Must not exceed ${limit} characters`
    } else {
      output[field] = typeof value === 'string' ? value.trim() || null : null
    }
  }

  let lines: InvoiceLineInput[] | undefined
  if ('lines' in body) {
    try {
      lines = validateLines(body.lines)
      output.lines = lines
    } catch (error) {
      if (error instanceof ApiError) throw error
      fields.lines = 'Invalid lines payload'
    }
  } else if (!partial) {
    lines = []
    output.lines = lines
  }

  if ('recipients' in body) {
    const recipients = validateRecipientsField(body.recipients, fields)
    if (recipients !== undefined) output.recipients = recipients
  }

  if (Object.keys(fields).length > 0) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Invoice validation failed', fields)
  }

  if (!partial) {
    return {
      client_id: output.client_id as string,
      currency: output.currency as string,
      lines: output.lines ?? [],
      ...(output.number !== undefined ? { number: output.number } : {}),
      ...(output.contact_id !== undefined ? { contact_id: output.contact_id } : {}),
      ...(output.owner_membership_id !== undefined
        ? { owner_membership_id: output.owner_membership_id }
        : {}),
      ...(output.issue_on !== undefined ? { issue_on: output.issue_on } : {}),
      ...(output.due_on !== undefined ? { due_on: output.due_on } : {}),
      ...(output.purchase_order_number !== undefined
        ? { purchase_order_number: output.purchase_order_number }
        : {}),
      ...(output.discount_cents !== undefined ? { discount_cents: output.discount_cents } : {}),
      ...(output.payment_terms !== undefined ? { payment_terms: output.payment_terms } : {}),
      ...(output.notes !== undefined ? { notes: output.notes } : {}),
      ...(output.internal_notes !== undefined ? { internal_notes: output.internal_notes } : {}),
      ...(output.recipients !== undefined ? { recipients: output.recipients } : {}),
    }
  }

  if (Object.keys(output).length === 0) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'At least one field is required', {
      body: 'At least one field is required',
    })
  }

  return output
}

function validateVoidBody(body: Record<string, unknown>): string {
  const value = body.void_reason
  if (typeof value !== 'string' || value.trim().length < 1 || value.trim().length > 2000) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Invoice void validation failed', {
      void_reason: 'Must be a string between 1 and 2000 characters',
    })
  }
  return value.trim()
}

/** Optional send body: `{ sent_at?: ISO timestamptz }` for migration overrides. */
export function validateSendInvoiceBody(
  body: Record<string, unknown>,
): { sent_at?: string } {
  const fields: Record<string, string> = {}
  for (const key of Object.keys(body)) {
    if (key !== 'sent_at') fields[key] = 'Field is not writable'
  }

  let sentAt: string | undefined
  if ('sent_at' in body) {
    const value = body.sent_at
    if (typeof value !== 'string' || !isStrictIsoTimestamp(value)) {
      fields.sent_at = 'Must be a strict ISO-8601 timestamptz'
    } else {
      sentAt = value
    }
  }

  if (Object.keys(fields).length > 0) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Invoice send validation failed', fields)
  }

  return sentAt !== undefined ? { sent_at: sentAt } : {}
}

function encodeCursor(row: InvoiceCursor): string {
  return btoa(JSON.stringify({ created_at: row.created_at, id: row.id }))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}

export function decodeInvoiceCursor(value: string): InvoiceCursor {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid base64url')
    const base64 = value.replaceAll('-', '+').replaceAll('_', '/')
    const padding = '='.repeat((4 - (base64.length % 4)) % 4)
    const cursor = JSON.parse(atob(`${base64}${padding}`)) as Partial<InvoiceCursor>
    const createdAt = cursor.created_at
    const id = parseUuid(cursor.id ?? null, 'cursor')
    if (typeof createdAt !== 'string' || !isStrictIsoTimestamp(createdAt)) {
      throw new Error('Invalid timestamp')
    }
    return { created_at: createdAt, id }
  } catch {
    throw new ApiError(400, 'BAD_REQUEST', 'cursor is invalid', {
      cursor: 'Must be a cursor returned by this endpoint',
    })
  }
}

function databaseError(error: DatabaseError, requestId: string): ApiError {
  if (error.message?.toLowerCase().includes('version conflict')) {
    return new ApiError(412, 'PRECONDITION_FAILED', 'Invoice version does not match If-Match')
  }
  const idempotencyError = idempotencyConflictError(error)
  if (idempotencyError) return idempotencyError
  if (error.code === '23505') {
    const msg = error.message?.toLowerCase() ?? ''
    if (msg.includes('invoices_org_number_uidx') || msg.includes('(org_id, number)')) {
      return new ApiError(409, 'CONFLICT', 'An invoice with this number already exists', {
        number: 'This invoice number is already in use',
      })
    }
    return new ApiError(409, 'CONFLICT', 'The invoice conflicts with an existing record')
  }
  if (error.code === '22023') {
    // Deliberate RAISE from our own RPCs; the message is user-facing.
    return new ApiError(422, 'VALIDATION_ERROR', error.message || 'Invoice validation failed')
  }
  if (error.code === '23503' || error.code === '23514' || error.code === '22003') {
    // Postgres-generated constraint messages leak schema details; keep generic.
    return new ApiError(422, 'VALIDATION_ERROR', 'The invoice failed a database constraint')
  }
  if (error.code === '42501') {
    return new ApiError(403, 'FORBIDDEN', 'This action is not permitted')
  }
  if (error.code === 'P0002') {
    return new ApiError(404, 'NOT_FOUND', error.message || 'Invoice not found')
  }
  console.error('Invoice database operation failed', {
    request_id: requestId,
    code: error.code,
    message: error.message,
  })
  return new ApiError(500, 'INTERNAL_ERROR', 'Invoice operation failed')
}

function asInvoiceDocument(data: Json): InvoiceDocument {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ApiError(500, 'INTERNAL_ERROR', 'Invoice RPC returned an unexpected payload')
  }
  const payload = data as {
    invoice?: InvoiceRow
    lines?: InvoiceLineRow[]
    recipients?: RecipientRow[]
  }
  if (!payload.invoice) {
    throw new ApiError(500, 'INTERNAL_ERROR', 'Invoice RPC returned an incomplete payload')
  }
  return {
    ...payload.invoice,
    lines: Array.isArray(payload.lines) ? payload.lines : [],
    recipients: Array.isArray(payload.recipients) ? payload.recipients : [],
  }
}

function toRpcPayload(input: InvoiceHeaderInput): Record<string, unknown> {
  const payload: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    if (key === 'lines') continue
    if (value !== undefined) payload[key] = value
  }
  return payload
}

async function listInvoices(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  requestId: string,
): Promise<Response> {
  const url = new URL(req.url)
  const limit = parseLimit(url.searchParams.get('limit'))
  const status = url.searchParams.get('status')
  if (status !== null && !INVOICE_STATUSES.includes(status as InvoiceStatus)) {
    throw new ApiError(400, 'BAD_REQUEST', 'status is not supported', {
      status: 'Must be one of draft, sent, partial, paid, void',
    })
  }
  const clientId = url.searchParams.get('client_id')
  const cursorValue = url.searchParams.get('cursor')
  const cursor = cursorValue ? decodeInvoiceCursor(cursorValue) : null

  let query = db
    .from('invoices')
    .select(`${INVOICE_SELECT},client:clients!invoices_client_fk(name)`)
    .eq('org_id', orgId)
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit + 1)

  if (status) query = query.eq('status', status as InvoiceStatus)
  if (clientId) query = query.eq('client_id', parseUuid(clientId, 'client_id'))
  if (cursor) {
    query = query.or(
      `created_at.lt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.lt.${cursor.id})`,
    )
  }

  const { data, error } = await query
  if (error) throw databaseError(error, requestId)

  const rows = data ?? []
  const hasNextPage = rows.length > limit
  const page = hasNextPage ? rows.slice(0, limit) : rows
  const last = page[page.length - 1]

  return jsonResponse(
    {
      data: page,
      meta: {
        next_cursor: hasNextPage && last
          ? encodeCursor({ created_at: last.created_at, id: last.id })
          : null,
      },
    },
    200,
    requestId,
  )
}

async function createInvoice(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  requestId: string,
  actorUserId?: string | null,
): Promise<Response> {
  const { data: organisation, error: orgError } = await db
    .from('organisations')
    .select('default_currency')
    .eq('id', orgId)
    .is('deleted_at', null)
    .maybeSingle()
  if (orgError) throw databaseError(orgError, requestId)
  if (!organisation) throw new ApiError(404, 'NOT_FOUND', 'Organisation not found')

  const body = await jsonBody(req)
  const validated = validateInvoiceBody(body, false, {
    defaultCurrency: organisation.default_currency,
  })
  const { lines, ...header } = validated

  const { data, error } = await db.rpc('create_invoice_draft', {
    p_org_id: orgId,
    p_payload: toRpcPayload(header) as Json,
    p_lines: lines as unknown as Json,
    ...(actorUserId ? { p_actor_id: actorUserId } : {}),
  })

  if (error) throw databaseError(error, requestId)
  const document = asInvoiceDocument(data)

  return jsonResponse({ data: document }, 201, requestId, {
    etag: etag(document.version),
    location: `/api/v1/invoices/${document.id}`,
  })
}

async function findInvoiceDocument(
  db: DatabaseClient,
  orgId: string,
  invoiceId: string,
  requestId: string,
  actorUserId?: string | null,
): Promise<InvoiceDocument> {
  // Single transactional RPC: FOR SHARE on the header, then lines, so a concurrent
  // save cannot return a stale ETag with replaced lines.
  const { data, error } = await db.rpc('get_invoice_document', {
    p_invoice_id: invoiceId,
    p_org_id: orgId,
    ...(actorUserId ? { p_actor_id: actorUserId } : {}),
  })

  if (error) throw databaseError(error, requestId)
  return asInvoiceDocument(data)
}

async function getInvoice(
  db: DatabaseClient,
  orgId: string,
  invoiceId: string,
  requestId: string,
  actorUserId?: string | null,
): Promise<Response> {
  const data = await findInvoiceDocument(db, orgId, invoiceId, requestId, actorUserId)
  return jsonResponse({ data }, 200, requestId, { etag: etag(data.version) })
}

async function updateInvoice(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  invoiceId: string,
  requestId: string,
  actorUserId?: string | null,
): Promise<Response> {
  const version = parseVersion(req)
  const current = await findInvoiceDocument(db, orgId, invoiceId, requestId, actorUserId)
  if (current.version !== version) {
    throw new ApiError(412, 'PRECONDITION_FAILED', 'Invoice version does not match If-Match')
  }
  if (current.status !== 'draft') {
    throw new ApiError(409, 'CONFLICT', 'Only draft invoices can be edited in this release')
  }

  const validated = validateInvoiceBody(await jsonBody(req), true)
  const { lines, ...header } = validated

  const { data, error } = await db.rpc('save_invoice_draft', {
    p_invoice_id: invoiceId,
    p_org_id: orgId,
    p_expected_version: version,
    p_payload: toRpcPayload(header) as Json,
    p_lines: lines === undefined ? null : lines as unknown as Json,
    ...(actorUserId ? { p_actor_id: actorUserId } : {}),
  })

  if (error) throw databaseError(error, requestId)
  const document = asInvoiceDocument(data)

  return jsonResponse({ data: document }, 200, requestId, {
    etag: etag(document.version),
  })
}

async function deleteInvoice(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  invoiceId: string,
  requestId: string,
): Promise<Response> {
  const version = parseVersion(req)
  const current = await findInvoiceDocument(db, orgId, invoiceId, requestId)
  if (current.version !== version) {
    throw new ApiError(412, 'PRECONDITION_FAILED', 'Invoice version does not match If-Match')
  }

  const { error } = await db.rpc('soft_delete_invoice_draft', {
    p_invoice_id: invoiceId,
    p_org_id: orgId,
    p_expected_version: version,
  })

  if (error) throw databaseError(error, requestId)

  return new Response(null, {
    status: 204,
    headers: { 'x-request-id': requestId },
  })
}

/** Idempotency request payload — omits expected_version (If-Match is first-exec only). */
export function invoiceLifecycleIdempotencyPayload(
  invoiceId: string,
  extras: Record<string, unknown> = {},
): Record<string, unknown> {
  return { invoice_id: invoiceId, ...extras }
}

function invoiceEnvelopeResponse(
  envelope: IdempotencyEnvelope,
  requestId: string,
  rawKey: string,
): Response {
  return jsonResponse(
    envelope.response_body ?? { data: null },
    envelope.response_status ?? 200,
    requestId,
    {
      ...(envelope.response_headers ?? {}),
      [IDEMPOTENCY_KEY_HEADER]: rawKey,
    },
  )
}

function formatInvoiceMoney(cents: number, currency: string): string {
  const amount = cents / 100
  try {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(amount)
  } catch {
    return `${currency} ${amount.toFixed(2)}`
  }
}

function clientNameFromPartySnapshot(snapshot: Json | null): string | null {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null
  const client = (snapshot as Record<string, unknown>).client
  if (!client || typeof client !== 'object' || Array.isArray(client)) return null
  const name = (client as Record<string, unknown>).name
  return typeof name === 'string' && name.trim().length > 0 ? name.trim() : null
}

function invoiceMailApiError(error: InvoiceDocumentMailError): ApiError {
  if (
    error.code === 'credentials_missing' ||
    error.code === 'credentials_disabled' ||
    error.code === 'recipients_missing'
  ) {
    return new ApiError(422, 'VALIDATION_ERROR', error.message)
  }
  return new ApiError(502, 'UPSTREAM_ERROR', error.message)
}

async function resolveInvoiceRecipientEmails(
  db: DatabaseClient,
  orgId: string,
  invoiceId: string,
  requestId: string,
): Promise<string[]> {
  const { data: recipientRows, error: recipientsError } = await db
    .from('invoice_recipients')
    .select('contact_id, position')
    .eq('invoice_id', invoiceId)
    .eq('org_id', orgId)
    .order('position')
  if (recipientsError) throw databaseError(recipientsError, requestId)

  const contactIds = (recipientRows ?? [])
    .map((row) => row.contact_id)
    .filter((id): id is string => typeof id === 'string')
  if (contactIds.length < 1) return []

  const { data: contacts, error: contactsError } = await db
    .from('contacts')
    .select('id, primary_email')
    .eq('org_id', orgId)
    .in('id', contactIds)
    .is('deleted_at', null)
  if (contactsError) throw databaseError(contactsError, requestId)

  const emailById = new Map<string, string>()
  for (const contact of contacts ?? []) {
    const email = contact.primary_email?.trim()
    if (email) emailById.set(contact.id, email)
  }

  const toAddresses: string[] = []
  for (const id of contactIds) {
    const email = emailById.get(id)
    if (email) toAddresses.push(email)
  }
  return toAddresses
}

async function recordCopyEmailAuditSafe(
  service: DatabaseClient,
  orgId: string,
  invoiceId: string,
  copyDelivery: InvoiceCopyDeliverySummary,
  requestId: string,
): Promise<void> {
  if (!copyDelivery.attempted) return
  try {
    if (copyDelivery.recipients.length > 0) {
      await service.rpc('record_invoice_copy_email_audit', {
        p_org_id: orgId,
        p_invoice_id: invoiceId,
        p_action: 'invoice.copy_email_sent',
        p_metadata: {
          recipients: copyDelivery.recipients,
          message_ids: copyDelivery.message_ids,
          source: 'manual',
        } as unknown as Json,
      })
    }
    if (copyDelivery.failed.length > 0) {
      console.error('Invoice third-party copy email partially or fully failed', {
        request_id: requestId,
        org_id: orgId,
        invoice_id: invoiceId,
        failed: copyDelivery.failed,
      })
      await service.rpc('record_invoice_copy_email_audit', {
        p_org_id: orgId,
        p_invoice_id: invoiceId,
        p_action: 'invoice.copy_email_failed',
        p_metadata: {
          failed: copyDelivery.failed,
          source: 'manual',
        } as unknown as Json,
      })
    }
  } catch (auditError) {
    console.error('Failed to record invoice copy email audit event', {
      request_id: requestId,
      error: auditError instanceof Error ? auditError.message : 'unknown',
    })
  }
}

function resolveInvoiceMailServiceClient(fallbackDb: DatabaseClient): DatabaseClient {
  if (Deno.env.get('SUPABASE_URL') && Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')) {
    return serviceRoleDb()
  }
  return fallbackDb
}

async function emailInvoiceDocument(
  db: DatabaseClient,
  orgId: string,
  invoice: InvoiceDocument,
  requestId: string,
): Promise<void> {
  const toAddresses = await resolveInvoiceRecipientEmails(db, orgId, invoice.id, requestId)
  if (toAddresses.length < 1) {
    throw new ApiError(
      422,
      'VALIDATION_ERROR',
      'Add a recipient with an email address before sending this invoice',
    )
  }

  const { data: org, error: orgError } = await db
    .from('organisations')
    .select('name, legal_name')
    .eq('id', orgId)
    .maybeSingle()
  if (orgError) throw databaseError(orgError, requestId)

  const { data: client, error: clientError } = await db
    .from('clients')
    .select('name')
    .eq('id', invoice.client_id)
    .eq('org_id', orgId)
    .is('deleted_at', null)
    .maybeSingle()
  if (clientError) throw databaseError(clientError, requestId)

  const clientName = client?.name?.trim() ||
    clientNameFromPartySnapshot(invoice.party_snapshot) ||
    'Client'
  const orgName = org?.legal_name?.trim() || org?.name?.trim() || 'Organisation'
  const invoiceNumber = invoice.number?.trim() || invoice.id.slice(0, 8)
  const pdfFilename = `invoice-${invoiceNumber.replace(/[^a-zA-Z0-9._-]+/g, '-')}.pdf`

  const pdfBytes = await buildInvoicePdfBytes({
    orgName,
    invoiceNumber,
    clientName,
    issueOn: invoice.issue_on,
    dueOn: invoice.due_on,
    currency: invoice.currency,
    lines: invoice.lines.map((line) => ({
      description: line.description,
      quantity: line.quantity,
      unitLabel: null,
      discountPercent: line.discount_percent,
      totalCents: line.total_cents,
    })),
    subtotalCents: invoice.subtotal_cents,
    discountCents: invoice.discount_cents,
    taxCents: invoice.tax_cents,
    totalCents: invoice.total_cents,
  })

  const mailService = resolveInvoiceMailServiceClient(db)

  try {
    const sent = await sendInvoiceDocumentEmail({
      service: mailService,
      orgId,
      toAddresses,
      invoiceNumber,
      clientName,
      totalLabel: formatInvoiceMoney(invoice.total_cents, invoice.currency),
      issueOn: invoice.issue_on,
      dueOn: invoice.due_on,
      orgName,
      pdfBytes,
      pdfFilename,
    })
    await recordCopyEmailAuditSafe(mailService, orgId, invoice.id, sent.copy_delivery, requestId)
  } catch (error) {
    if (error instanceof InvoiceDocumentMailError) throw invoiceMailApiError(error)
    throw error
  }
}

async function runMarkInvoiceSent(params: {
  db: DatabaseClient
  orgId: string
  invoiceId: string
  requestId: string
  route: string
  version: number
  rawKey: string
  sendBody: { sent_at?: string }
  actorUserId?: string | null
}): Promise<IdempotencyEnvelope> {
  const {
    db,
    orgId,
    invoiceId,
    requestId,
    route,
    version,
    rawKey,
    sendBody,
    actorUserId,
  } = params
  const requestHash = await hashIdempotencyRequest(
    route,
    invoiceLifecycleIdempotencyPayload(
      invoiceId,
      sendBody.sent_at !== undefined ? { sent_at: sendBody.sent_at } : {},
    ),
  )
  const keyHash = await sha256Hex(rawKey)

  const { data, error } = await db.rpc('send_invoice_idempotent', {
    p_invoice_id: invoiceId,
    p_org_id: orgId,
    p_expected_version: version,
    p_idempotency_key_hash: keyHash,
    p_request_hash: requestHash,
    p_route: route,
    ...(sendBody.sent_at !== undefined ? { p_sent_at: sendBody.sent_at } : {}),
    ...(actorUserId ? { p_actor_id: actorUserId } : {}),
  })

  if (error) throw databaseError(error, requestId)
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ApiError(500, 'INTERNAL_ERROR', 'Invoice send returned an unexpected payload')
  }
  return data as IdempotencyEnvelope
}

async function parseOptionalSendBody(req: Request): Promise<{ sent_at?: string }> {
  const contentType = req.headers.get('content-type') ?? ''
  if (!contentType.toLowerCase().includes('application/json')) return {}
  return validateSendInvoiceBody(await jsonBody(req))
}

/** Status-only: draft → sent. No email, no playbooks. */
async function markSentInvoiceRoute(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  invoiceId: string,
  requestId: string,
  actorUserId?: string | null,
): Promise<Response> {
  const version = parseVersion(req)
  const rawKey = parseIdempotencyKey(req)
  const sendBody = await parseOptionalSendBody(req)
  const envelope = await runMarkInvoiceSent({
    db,
    orgId,
    invoiceId,
    requestId,
    route: `/api/v1/invoices/${invoiceId}/mark-sent`,
    version,
    rawKey,
    sendBody,
    actorUserId,
  })
  return invoiceEnvelopeResponse(envelope, requestId, rawKey)
}

/**
 * Email the invoice PDF via org invoice email, then mark sent.
 * Playbooks fire on JWT/CRM path (no api_key actor) after a non-replay success.
 * Idempotent replays skip email (invoice already left draft).
 */
async function sendInvoiceRoute(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  invoiceId: string,
  requestId: string,
  actorUserId?: string | null,
): Promise<Response> {
  const version = parseVersion(req)
  const rawKey = parseIdempotencyKey(req)
  const sendBody = await parseOptionalSendBody(req)
  const current = await findInvoiceDocument(db, orgId, invoiceId, requestId, actorUserId)

  if (current.status === 'draft') {
    if (current.version !== version) {
      throw new ApiError(412, 'PRECONDITION_FAILED', 'Invoice version does not match If-Match')
    }
    await emailInvoiceDocument(db, orgId, current, requestId)
  }

  const envelope = await runMarkInvoiceSent({
    db,
    orgId,
    invoiceId,
    requestId,
    route: `/api/v1/invoices/${invoiceId}/send`,
    version,
    rawKey,
    sendBody,
    actorUserId,
  })

  // API-key path passes actorUserId — skip playbooks to avoid duplicate outbound mail.
  if (envelope.replay !== true && !actorUserId) {
    await dispatchPlaybookTriggersSafe({
      orgId,
      triggerKind: 'invoice.sent',
      rootEntityType: 'invoice',
      rootEntityId: invoiceId,
      payload: { invoice_id: invoiceId },
    })
  }
  return invoiceEnvelopeResponse(envelope, requestId, rawKey)
}

async function voidInvoiceRoute(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  invoiceId: string,
  requestId: string,
  actorUserId?: string | null,
): Promise<Response> {
  const version = parseVersion(req)
  const voidReason = validateVoidBody(await jsonBody(req))
  const rawKey = parseIdempotencyKey(req)
  const route = `/api/v1/invoices/${invoiceId}/void`
  const requestHash = await hashIdempotencyRequest(
    route,
    invoiceLifecycleIdempotencyPayload(invoiceId, { void_reason: voidReason }),
  )
  const keyHash = await sha256Hex(rawKey)

  const { data, error } = await db.rpc('void_invoice_idempotent', {
    p_invoice_id: invoiceId,
    p_org_id: orgId,
    p_expected_version: version,
    p_void_reason: voidReason,
    p_idempotency_key_hash: keyHash,
    p_request_hash: requestHash,
    p_route: route,
    ...(actorUserId ? { p_actor_id: actorUserId } : {}),
  })

  if (error) throw databaseError(error, requestId)
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ApiError(500, 'INTERNAL_ERROR', 'Invoice void returned an unexpected payload')
  }
  return invoiceEnvelopeResponse(data as IdempotencyEnvelope, requestId, rawKey)
}

/** Primary contract: POST /api/v1/invoices/from-quote with `{ quote_id }`. */
export async function createInvoiceFromQuoteRoute(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  requestId: string,
  quoteIdFromPath?: string,
): Promise<Response> {
  if (req.method !== 'POST') {
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for quote conversion')
  }

  let quoteId = quoteIdFromPath
  if (!quoteId) {
    const body = await jsonBody(req)
    if (!('quote_id' in body) || typeof body.quote_id !== 'string') {
      throw new ApiError(400, 'BAD_REQUEST', 'quote_id is required', {
        quote_id: 'Must be a UUID',
      })
    }
    quoteId = parseUuid(body.quote_id, 'quote_id')
  }

  const { data, error } = await db.rpc('create_invoice_from_quote', {
    p_quote_id: quoteId,
    p_org_id: orgId,
  })

  if (error) throw databaseError(error, requestId)
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ApiError(500, 'INTERNAL_ERROR', 'Invoice RPC returned an unexpected payload')
  }
  const created = (data as { created?: boolean }).created !== false
  const document = asInvoiceDocument(data as Json)

  return jsonResponse({ data: document }, created ? 201 : 200, requestId, {
    etag: etag(document.version),
    location: `/api/v1/invoices/${document.id}`,
  })
}

export function handleInvoices(
  req: Request,
  db: DatabaseClient,
  path: string,
  orgId: string,
  requestId: string,
  actorUserId?: string | null,
): Promise<Response> {
  if (path === '/api/v1/invoices') {
    if (req.method === 'GET') return listInvoices(req, db, orgId, requestId)
    if (req.method === 'POST') {
      return createInvoice(req, db, orgId, requestId, actorUserId)
    }
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for invoices')
  }

  if (path === '/api/v1/invoices/from-quote') {
    if (req.method === 'POST') {
      return createInvoiceFromQuoteRoute(req, db, orgId, requestId)
    }
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for invoice from-quote')
  }

  const itemMatch = path.match(
    /^\/api\/v1\/invoices\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(?:\/(send|mark-sent|void))?$/i,
  )
  if (!itemMatch) throw new ApiError(404, 'NOT_FOUND', 'Route not found')

  const invoiceId = itemMatch[1]
  const action = itemMatch[2]

  if (action === 'send') {
    if (req.method === 'POST') {
      return sendInvoiceRoute(req, db, orgId, invoiceId, requestId, actorUserId)
    }
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for invoice send')
  }

  if (action === 'mark-sent') {
    if (req.method === 'POST') {
      return markSentInvoiceRoute(req, db, orgId, invoiceId, requestId, actorUserId)
    }
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for invoice mark-sent')
  }

  if (action === 'void') {
    if (req.method === 'POST') {
      return voidInvoiceRoute(req, db, orgId, invoiceId, requestId, actorUserId)
    }
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for invoice void')
  }

  if (req.method === 'GET') return getInvoice(db, orgId, invoiceId, requestId, actorUserId)
  if (req.method === 'PATCH') {
    return updateInvoice(req, db, orgId, invoiceId, requestId, actorUserId)
  }
  if (req.method === 'DELETE') return deleteInvoice(req, db, orgId, invoiceId, requestId)
  throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for invoice')
}
