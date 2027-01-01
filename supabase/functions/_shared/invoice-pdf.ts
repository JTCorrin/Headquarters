import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, InvoiceLineRow, InvoiceRow, Json } from './database.ts'
import { formatOrgLetterheadLines } from './letterhead.ts'
import {
  buildMoneyDocumentDef,
  invoiceDocumentLine,
  type MoneyDocumentInput,
} from './money-document.ts'
import { InvoiceDocumentMailError } from './invoice-document-mail.ts'
import { Buffer } from 'node:buffer'

type DatabaseClient = SupabaseClient<Database>
type Invoice = Pick<
  InvoiceRow,
  | 'id'
  | 'number'
  | 'client_id'
  | 'party_snapshot'
  | 'issue_on'
  | 'due_on'
  | 'currency'
  | 'subtotal_cents'
  | 'discount_cents'
  | 'tax_cents'
  | 'total_cents'
>
type Line = Pick<
  InvoiceLineRow,
  | 'id'
  | 'sku_snapshot'
  | 'description'
  | 'quantity'
  | 'unit_price_cents'
  | 'discount_percent'
  | 'total_cents'
>

// Use the same self-contained renderer and embedded Roboto fonts as Download PDF.
// Load them only on the email path, not on every API request.
async function loadRenderer() {
  const [{ default: pdfMake }, { default: fonts }] = await Promise.all([
    import('npm:pdfmake@0.3.11/build/pdfmake.js'),
    import('npm:pdfmake@0.3.11/build/vfs_fonts.js'),
  ])
  pdfMake.addVirtualFileSystem(fonts)
  return pdfMake
}

let renderer: ReturnType<typeof loadRenderer> | undefined

export async function buildInvoicePdfBytes(
  input: MoneyDocumentInput,
): Promise<Uint8Array> {
  renderer ??= loadRenderer().catch((error) => {
    renderer = undefined
    throw error
  })
  const pdfMake = await renderer
  const render = async (data: MoneyDocumentInput) =>
    new Uint8Array(
      await pdfMake.createPdf(buildMoneyDocumentDef(data)).getBuffer(),
    )
  try {
    return await render(input)
  } catch (error) {
    // Match the text letterhead fallback for an unreadable stored logo.
    if (!input.orgLogoDataUrl || !String(error).includes('Invalid image')) {
      throw error
    }
    return await render({ ...input, orgLogoDataUrl: undefined })
  }
}

async function loadLogo(
  service: DatabaseClient,
  orgId: string,
  path?: string | null,
) {
  // Never let a user-controlled path read another organisation's objects.
  if (
    !path ||
    !['png', 'jpg', 'jpeg'].some((ext) => path === `org/${orgId}/branding/logo.${ext}`)
  ) {
    return undefined
  }
  const { data, error } = await service.storage.from('org-assets').download(
    path,
  )
  if (error || !data || data.size > 2_097_152) return undefined
  const mime = path.endsWith('.png') ? 'image/png' : 'image/jpeg'
  return `data:${mime};base64,${Buffer.from(await data.arrayBuffer()).toString('base64')}`
}

function clientNameFromSnapshot(snapshot: Json | null) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return
  }
  const client = snapshot.client
  if (!client || typeof client !== 'object' || Array.isArray(client)) return
  return typeof client.name === 'string' ? client.name.trim() : undefined
}

async function resolveRecipients(
  db: DatabaseClient,
  orgId: string,
  invoiceId: string,
) {
  const { data: rows, error } = await db.from('invoice_recipients')
    .select('contact_id, position, is_billing')
    .eq('invoice_id', invoiceId).eq('org_id', orgId).order('position')
  if (error) throw error
  if (!rows?.length) return { toAddresses: [], attentionLine: undefined }

  const { data: contacts, error: contactsError } = await db.from('contacts')
    .select('id, primary_email, display_name').eq('org_id', orgId)
    .in('id', rows.map((row) => row.contact_id)).is('deleted_at', null)
  if (contactsError) throw contactsError
  const byId = new Map(contacts?.map((contact) => [contact.id, contact]))
  const toAddresses: string[] = []
  const names: string[] = []
  for (const row of rows) {
    const contact = byId.get(row.contact_id)
    const email = contact?.primary_email?.trim()
    if (email) toAddresses.push(email)
    // The same PDF goes to every recipient. Don't list email addresses on it.
    const name = contact?.display_name?.trim()
    if (!name || name.includes('@')) continue
    if (row.is_billing) names.unshift(name)
    else names.push(name)
  }
  const attentionLine = names.length
    ? 'Attn: ' + names[0] +
      (names.length > 1 ? '; ' + names.slice(1).join(', ') : '')
    : undefined
  return { toAddresses, attentionLine }
}

/** Manual Send, MCP and scheduled deliveries must all prepare the same attachment. */
export async function prepareInvoicePdf(
  db: DatabaseClient,
  orgId: string,
  invoice: Invoice,
  lines: Line[],
  mode: { kind: 'delivery' } | { kind: 'copy'; status: InvoiceRow['status'] },
  getService: () => DatabaseClient = () => db,
) {
  const { toAddresses, attentionLine } = await resolveRecipients(
    db,
    orgId,
    invoice.id,
  )
  if (mode.kind === 'delivery' && !toAddresses.length) {
    throw new InvoiceDocumentMailError(
      'recipients_missing',
      'Add a recipient with an email address before sending this invoice',
    )
  }

  const { data: org, error: orgError } = await db.from('organisations')
    .select(
      'name,legal_name,logo_path,billing_email,phone,website_url,tax_identifier,registration_number,address_line1,address_line2,city,region,postal_code,country_code',
    )
    .eq('id', orgId).maybeSingle()
  if (orgError) throw orgError
  const { data: client, error: clientError } = await db.from('clients').select(
    'name',
  )
    .eq('id', invoice.client_id).eq('org_id', orgId).is('deleted_at', null)
    .maybeSingle()
  if (clientError) throw clientError

  const orgName = org?.legal_name?.trim() || org?.name?.trim() ||
    'Organisation'
  const clientName = clientNameFromSnapshot(invoice.party_snapshot) ||
    client?.name?.trim() || 'Client'
  const invoiceNumber = invoice.number?.trim() || invoice.id.slice(0, 8)
  const pdfBytes = await buildInvoicePdfBytes({
    kind: 'invoice',
    orgName: org?.name?.trim() || orgName,
    orgAddressLines: org ? formatOrgLetterheadLines(org) : [],
    orgLogoDataUrl: org?.logo_path ? await loadLogo(getService(), orgId, org.logo_path) : undefined,
    documentNumber: invoiceNumber,
    status: mode.kind === 'delivery' ? 'sent' : mode.status,
    partyLabel: 'Bill to',
    partyName: clientName,
    attentionLine,
    issueDate: invoice.issue_on,
    dueOn: invoice.due_on,
    currency: invoice.currency,
    lines: lines.map(invoiceDocumentLine),
    totals: {
      subtotalCents: invoice.subtotal_cents,
      discountCents: invoice.discount_cents,
      taxCents: invoice.tax_cents,
      totalCents: invoice.total_cents,
    },
  })
  return {
    orgId,
    toAddresses,
    orgName,
    clientName,
    invoiceNumber,
    pdfBytes,
    pdfFilename: `invoice-${invoiceNumber.replace(/[^a-zA-Z0-9._-]+/g, '-')}.pdf`,
    issueOn: invoice.issue_on,
    dueOn: invoice.due_on,
    totalLabel: new Intl.NumberFormat('en-GB', {
      style: 'currency',
      currency: invoice.currency,
    }).format(invoice.total_cents / 100),
  }
}
