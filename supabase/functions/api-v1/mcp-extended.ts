import type { SupabaseClient } from '@supabase/supabase-js'
import { serviceRoleDb } from './api-keys.ts'
import type { Database } from '../_shared/database.ts'
import {
  formatAgentFromHeader,
  resolveOrgAgentEmailAuth,
} from '../_shared/org-agent-email-credentials.ts'
import { generateOutboundMessageId, sendSmtpMail, SmtpSendError } from '../_shared/smtp-outbound.ts'
import { handleBills } from './bills.ts'
import { handleAssistantJobs } from './assistant-jobs.ts'
import { handleDashboardSummary } from './dashboard.ts'
import {
  createDocumentFolderForMcp,
  createDocumentUploadUrlForMcp,
  finalizeDocumentUploadForMcp,
  handleDocuments,
  listDocumentsForMcp,
  moveDocumentForMcp,
  readDocumentForMcp,
  uploadDocumentForMcp,
} from './documents.ts'
import { composeEntityEmailMessage, handleEmailMessages } from './email-messages.ts'
import { ApiError, parseLimit, parseUuid } from './http.ts'
import { getInvoicePdfCopy } from './invoices.ts'
import { Buffer } from 'node:buffer'
import { handleLeads } from './leads.ts'
import { listEntityEmailMessages, listMyEmailMessages } from './mailbox.ts'
import { handleNotes } from './notes.ts'
import { handleNotifications } from './notifications.ts'
import { handleOrgMembers } from './org-members.ts'
import { handleOrganisationConfiguration } from './organisations.ts'
import { handlePlaybooks } from './playbooks.ts'
import { handleRecurringInvoices } from './recurring-invoices.ts'
import { handleTaxRates } from './tax-rates.ts'
import { handleOrgTimelineEvents, handleTimelineEvents } from './timeline-events.ts'
import { handleVendors } from './vendors.ts'

type MembershipRole = Database['public']['Tables']['memberships']['Row']['role']

export type McpActorAuth = {
  db: SupabaseClient<Database>
  userId: string | null
  membership: { id: string; role: MembershipRole }
  orgId: string
  actorType: 'user' | 'api_key'
  apiKeyId: string | null
  allowDelegatedAgentEmail?: boolean
}

export type McpToolDef = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

const USER_ONLY_TOOLS = new Set([
  'delete_invoice_draft',
  'list_notes',
  'get_note',
  'create_note',
  'update_note',
  'list_my_emails',
  'compose_entity_email',
  'reply_email',
  'send_agent_email',
  'list_notifications',
  'list_assistant_jobs',
  'get_assistant_job',
  'create_assistant_job',
  'update_assistant_job',
  'delete_assistant_job',
])

const API_KEY_ONLY_TOOLS = new Set([
  'ask_ai_assistant',
])

const ASSISTANT_JOB_TOOLS = new Set([
  'list_assistant_jobs',
  'get_assistant_job',
  'create_assistant_job',
  'update_assistant_job',
  'delete_assistant_job',
])

const BILLING_ALLOWED_TOOLS = new Set([
  'search_crm',
  'get_dashboard_summary',
  'get_org_config',
  'list_tax_rates',
  'list_clients',
  'get_client',
  'list_vendors',
  'get_vendor',
  'list_invoices',
  'get_invoice',
  'get_invoice_pdf',
  'list_bills',
  'get_bill',
  'list_payments',
  'get_payment',
  'list_products',
  'get_product',
  'list_product_categories',
  'get_product_category',
  'list_recurring_invoices',
  'get_recurring_invoice',
  'list_documents',
  'list_entity_documents',
  'read_document',
  'list_org_timeline',
  'list_entity_timeline',
  'send_agent_email',
  'list_agent_email_runs',
])

const WRITE_TOOL_PREFIXES = [
  'create_',
  'update_',
  'delete_',
  'send_',
  'accept_',
  'reject_',
  'mark_',
  'void_',
  'allocate_',
  'reverse_',
  'adjust_',
  'replace_',
  'launch_',
  'activate_',
  'pause_',
  'resume_',
  'cancel_',
  'add_',
  'convert_',
  'compose_',
  'reply_',
  'upload_',
  'finalize_',
  'move_',
  'ask_',
]

export function isWriteMcpTool(name: string): boolean {
  return WRITE_TOOL_PREFIXES.some((prefix) => name.startsWith(prefix))
}

export function filterToolsForAuth<T extends { name: string }>(
  tools: T[],
  auth: McpActorAuth,
): T[] {
  return tools.filter((t) => {
    if (API_KEY_ONLY_TOOLS.has(t.name)) {
      if (auth.actorType !== 'api_key' || auth.allowDelegatedAgentEmail) {
        return false
      }
    }
    if (auth.actorType === 'api_key' && USER_ONLY_TOOLS.has(t.name)) {
      if (!(auth.allowDelegatedAgentEmail && t.name === 'send_agent_email')) {
        return false
      }
    }
    if (auth.membership.role === 'billing' && !BILLING_ALLOWED_TOOLS.has(t.name)) {
      return false
    }
    if (auth.membership.role === 'readonly' && ASSISTANT_JOB_TOOLS.has(t.name)) {
      return false
    }
    if (
      auth.membership.role === 'readonly' && isWriteMcpTool(t.name) && t.name !== 'send_agent_email'
    ) {
      return false
    }
    return true
  })
}

export const EXTENDED_TOOLS: McpToolDef[] = [
  {
    name: 'search_crm',
    description:
      'Search across contacts, clients, leads, projects, tasks, invoices, quotes, bills, vendors, products, meetings, documents, and notes by keyword. Always prefer this first to resolve names, emails, or document titles/numbers into IDs.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 200 },
        types: {
          type: 'array',
          items: {
            type: 'string',
            enum: [
              'contacts',
              'clients',
              'leads',
              'projects',
              'tasks',
              'invoices',
              'quotes',
              'bills',
              'vendors',
              'products',
              'meetings',
              'documents',
              'notes',
            ],
          },
          description: 'Optional subset of entity collections to search.',
        },
        limit_per_type: { type: 'integer', minimum: 1, maximum: 20 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_dashboard_summary',
    description:
      'Get the organisation financial & pipeline summary: KPIs (outstanding, overdue, cash 30d, booked 30d), AR aging buckets, monthly cash vs booked trend, quote pipeline, and chase lists (overdue invoices, due soon, awaiting/expiring quotes).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'list_org_members',
    description:
      'List active members of the current organisation (membership_id, display_name, email, role). Use this to resolve team member names to membership UUIDs for task/lead/project assignment.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'get_org_config',
    description:
      'Get organisation configuration (name, default currency, timezone, locale, address, branding).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'list_tax_rates',
    description: 'List configured tax rates for the organisation.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_org_timeline',
    description: 'List recent activity / timeline events across the whole organisation.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        cursor: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_entity_timeline',
    description:
      'List timeline events (notes, calls, emails, payments, status changes) for a specific entity.',
    inputSchema: {
      type: 'object',
      properties: {
        entity_type: {
          type: 'string',
          enum: ['contact', 'lead', 'client', 'quote', 'invoice', 'bill', 'project', 'meeting'],
        },
        entity_id: { type: 'string', format: 'uuid' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      required: ['entity_type', 'entity_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'convert_lead',
    description:
      'Convert a lead to won and link/create a client (POST /api/v1/leads/{id}/convert). Requires version for If-Match.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        version: { type: 'integer', minimum: 1 },
        client_id: { type: ['string', 'null'], format: 'uuid' },
        client_name: { type: 'string' },
      },
      required: ['id', 'version'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_vendors',
    description: 'List vendors/suppliers in the organisation.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        cursor: { type: 'string' },
        status: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_vendor',
    description: 'Get a vendor by id.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', format: 'uuid' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_vendor',
    description: 'Create a vendor/supplier.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        status: { type: 'string', enum: ['active', 'inactive', 'archived'] },
        primary_email: { type: ['string', 'null'] },
        phone: { type: ['string', 'null'] },
        website_url: { type: ['string', 'null'] },
        default_currency: { type: ['string', 'null'] },
        payment_terms_days: { type: ['integer', 'null'], minimum: 0 },
        notes: { type: ['string', 'null'] },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_vendor',
    description: 'Update a vendor. Requires version for If-Match.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        version: { type: 'integer', minimum: 1 },
        name: { type: 'string' },
        status: { type: 'string', enum: ['active', 'inactive', 'archived'] },
        primary_email: { type: ['string', 'null'] },
        phone: { type: ['string', 'null'] },
        website_url: { type: ['string', 'null'] },
        default_currency: { type: ['string', 'null'] },
        payment_terms_days: { type: ['integer', 'null'], minimum: 0 },
        notes: { type: ['string', 'null'] },
      },
      required: ['id', 'version'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_bills',
    description: 'List supplier bills (accounts payable).',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        cursor: { type: 'string' },
        status: { type: 'string' },
        vendor_id: { type: 'string', format: 'uuid' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_bill',
    description: 'Get a bill by id (header + lines).',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', format: 'uuid' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_bill',
    description: 'Create a draft supplier bill.',
    inputSchema: {
      type: 'object',
      properties: {
        vendor_id: { type: 'string', format: 'uuid' },
        reference: { type: ['string', 'null'] },
        currency: { type: 'string' },
        issue_on: { type: 'string' },
        due_on: { type: ['string', 'null'] },
        notes: { type: ['string', 'null'] },
        lines: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              description: { type: 'string' },
              quantity: { type: 'number' },
              unit_price_cents: { type: 'integer' },
              tax_rate_percent: { type: 'number' },
              position: { type: 'number' },
            },
            additionalProperties: false,
          },
        },
      },
      required: ['vendor_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_bill',
    description: 'Update a draft bill. Requires version for If-Match.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        version: { type: 'integer', minimum: 1 },
        vendor_id: { type: 'string', format: 'uuid' },
        reference: { type: ['string', 'null'] },
        currency: { type: 'string' },
        issue_on: { type: 'string' },
        due_on: { type: ['string', 'null'] },
        notes: { type: ['string', 'null'] },
        lines: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              description: { type: 'string' },
              quantity: { type: 'number' },
              unit_price_cents: { type: 'integer' },
              tax_rate_percent: { type: 'number' },
              position: { type: 'number' },
            },
            additionalProperties: false,
          },
        },
      },
      required: ['id', 'version'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_recurring_invoices',
    description: 'List recurring invoice schedules.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        cursor: { type: 'string' },
        status: {
          type: 'string',
          enum: ['draft', 'active', 'paused', 'completed', 'cancelled'],
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_recurring_invoice',
    description: 'Get a recurring invoice schedule by id (with lines & recent runs).',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', format: 'uuid' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_recurring_invoice',
    description:
      'Create a draft recurring invoice schedule (POST /api/v1/recurring-invoice-schedules). Required: name, client_id, frequency (daily|weekly|monthly|yearly), and lines (each with description_template, quantity, and unit_price_cents or product_id). Defaults: interval_count=1, due_days=14, delivery_mode=draft, pricing_mode=fixed, local_run_time=09:00:00. After creating a draft, call activate_recurring_invoice to start generating invoices on schedule.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 200 },
        client_id: { type: 'string', format: 'uuid' },
        contact_id: { type: ['string', 'null'], format: 'uuid' },
        owner_membership_id: { type: ['string', 'null'], format: 'uuid' },
        currency: { type: 'string' },
        frequency: { type: 'string', enum: ['daily', 'weekly', 'monthly', 'yearly'] },
        interval_count: { type: 'integer', minimum: 1, maximum: 365 },
        start_on: { type: 'string', description: 'YYYY-MM-DD' },
        anchor_on: { type: 'string', description: 'YYYY-MM-DD' },
        end_on: { type: ['string', 'null'], description: 'YYYY-MM-DD or null' },
        weekdays: {
          type: ['array', 'null'],
          items: { type: 'integer', minimum: 1, maximum: 7 },
          description: 'ISO weekdays 1 (Mon)–7 (Sun) for weekly schedules',
        },
        day_of_month: { type: ['integer', 'null'], minimum: 1, maximum: 31 },
        month_of_year: { type: ['integer', 'null'], minimum: 1, maximum: 12 },
        month_end_policy: { type: 'string', enum: ['clamp', 'last_day', 'skip'] },
        timezone: { type: 'string', description: 'IANA timezone e.g. Europe/London' },
        local_run_time: { type: 'string', description: 'HH:MM:SS (default 09:00:00)' },
        max_occurrences: { type: ['integer', 'null'], minimum: 1 },
        due_days: { type: 'integer', minimum: 0, maximum: 3650 },
        delivery_mode: { type: 'string', enum: ['draft', 'auto_send'] },
        pricing_mode: { type: 'string', enum: ['fixed', 'catalog_at_generation'] },
        catch_up_policy: { type: 'string', enum: ['skip', 'latest', 'all'] },
        max_catch_up_runs: { type: 'integer', minimum: 1, maximum: 12 },
        purchase_order_number: { type: ['string', 'null'] },
        payment_terms: { type: ['string', 'null'] },
        notes: { type: ['string', 'null'] },
        internal_notes: { type: ['string', 'null'] },
        recipients: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              contact_id: { type: 'string', format: 'uuid' },
              is_billing: { type: 'boolean' },
            },
            required: ['contact_id'],
            additionalProperties: false,
          },
        },
        lines: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              product_id: { type: ['string', 'null'], format: 'uuid' },
              description_template: { type: 'string', minLength: 1, maxLength: 200 },
              description: { type: 'string', minLength: 1, maxLength: 200 },
              quantity: { type: 'number' },
              unit_price_cents: { type: 'integer', minimum: 0 },
              discount_percent: { type: 'number', minimum: 0, maximum: 100 },
              tax_rate_percent: {
                type: 'number',
                minimum: 0,
                maximum: 100,
                description:
                  'Omit to inherit product tax rate, else org default. Send 0 for zero-rated.',
              },
              position: { type: 'integer', minimum: 0 },
              active: { type: 'boolean' },
            },
            required: ['quantity'],
            additionalProperties: false,
          },
        },
      },
      required: ['name', 'client_id', 'frequency', 'lines'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_recurring_invoice',
    description:
      'Update a draft or paused recurring invoice schedule. Send only changed fields. Supplying lines or recipients replaces that entire list. For an active schedule, pause it first, update it, then resume after a successful update unless the user wants it paused. Use the version returned by each preceding step. Leave previously paused schedules paused unless asked to resume.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        version: { type: 'integer', minimum: 1 },
        name: { type: 'string', minLength: 1, maxLength: 200 },
        client_id: { type: 'string', format: 'uuid' },
        contact_id: { type: ['string', 'null'], format: 'uuid' },
        owner_membership_id: { type: ['string', 'null'], format: 'uuid' },
        currency: { type: 'string' },
        frequency: { type: 'string', enum: ['daily', 'weekly', 'monthly', 'yearly'] },
        interval_count: { type: 'integer', minimum: 1, maximum: 365 },
        start_on: { type: 'string', description: 'YYYY-MM-DD' },
        anchor_on: { type: 'string', description: 'YYYY-MM-DD' },
        end_on: { type: ['string', 'null'], description: 'YYYY-MM-DD or null' },
        weekdays: {
          type: ['array', 'null'],
          items: { type: 'integer', minimum: 1, maximum: 7 },
        },
        day_of_month: { type: ['integer', 'null'], minimum: 1, maximum: 31 },
        month_of_year: { type: ['integer', 'null'], minimum: 1, maximum: 12 },
        month_end_policy: { type: 'string', enum: ['clamp', 'last_day', 'skip'] },
        timezone: { type: 'string' },
        local_run_time: { type: 'string', description: 'HH:MM:SS' },
        max_occurrences: { type: ['integer', 'null'], minimum: 1 },
        due_days: { type: 'integer', minimum: 0, maximum: 3650 },
        delivery_mode: { type: 'string', enum: ['draft', 'auto_send'] },
        pricing_mode: { type: 'string', enum: ['fixed', 'catalog_at_generation'] },
        catch_up_policy: { type: 'string', enum: ['skip', 'latest', 'all'] },
        max_catch_up_runs: { type: 'integer', minimum: 1, maximum: 12 },
        purchase_order_number: { type: ['string', 'null'] },
        payment_terms: { type: ['string', 'null'] },
        notes: { type: ['string', 'null'] },
        internal_notes: { type: ['string', 'null'] },
        recipients: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              contact_id: { type: 'string', format: 'uuid' },
              is_billing: { type: 'boolean' },
            },
            required: ['contact_id'],
            additionalProperties: false,
          },
        },
        lines: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              product_id: { type: ['string', 'null'], format: 'uuid' },
              description_template: { type: 'string', minLength: 1, maxLength: 200 },
              description: { type: 'string', minLength: 1, maxLength: 200 },
              quantity: { type: 'number' },
              unit_price_cents: { type: 'integer', minimum: 0 },
              discount_percent: { type: 'number', minimum: 0, maximum: 100 },
              tax_rate_percent: { type: 'number', minimum: 0, maximum: 100 },
              position: { type: 'integer', minimum: 0 },
              active: { type: 'boolean' },
            },
            required: ['quantity'],
            additionalProperties: false,
          },
        },
      },
      required: ['id', 'version'],
      additionalProperties: false,
    },
  },
  {
    name: 'activate_recurring_invoice',
    description:
      'Activate a draft recurring invoice schedule so it begins generating invoices on schedule. Requires version for If-Match.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        version: { type: 'integer', minimum: 1 },
        idempotency_key: { type: 'string' },
      },
      required: ['id', 'version'],
      additionalProperties: false,
    },
  },
  {
    name: 'pause_recurring_invoice',
    description: 'Pause an active recurring invoice schedule. Requires version for If-Match.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        version: { type: 'integer', minimum: 1 },
        idempotency_key: { type: 'string' },
      },
      required: ['id', 'version'],
      additionalProperties: false,
    },
  },
  {
    name: 'resume_recurring_invoice',
    description: 'Resume a paused recurring invoice schedule. Requires version for If-Match.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        version: { type: 'integer', minimum: 1 },
        idempotency_key: { type: 'string' },
      },
      required: ['id', 'version'],
      additionalProperties: false,
    },
  },
  {
    name: 'cancel_recurring_invoice',
    description: 'Permanently cancel a recurring invoice schedule. Requires version for If-Match.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        version: { type: 'integer', minimum: 1 },
        idempotency_key: { type: 'string' },
      },
      required: ['id', 'version'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_notes',
    description: 'List the current user’s private notes (optional q search or pinned filter).',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        q: { type: 'string' },
        pinned: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_note',
    description: 'Get one of the current user’s private notes by id.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', format: 'uuid' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_note',
    description: 'Create a private note for the current user.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        body_text: { type: 'string' },
        color: { type: 'string', enum: ['yellow', 'green', 'blue', 'pink', 'purple', 'gray'] },
        pinned: { type: 'boolean' },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_note',
    description: 'Update a private note. Requires version for If-Match.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        version: { type: 'integer', minimum: 1 },
        title: { type: 'string' },
        body_text: { type: 'string' },
        color: { type: 'string', enum: ['yellow', 'green', 'blue', 'pink', 'purple', 'gray'] },
        pinned: { type: 'boolean' },
      },
      required: ['id', 'version'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_my_emails',
    description: 'List recent emails from the current user’s synced personal inbox.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_entity_emails',
    description: 'List synced email messages linked to a contact, lead, or client.',
    inputSchema: {
      type: 'object',
      properties: {
        entity_type: { type: 'string', enum: ['contact', 'lead', 'client'] },
        entity_id: { type: 'string', format: 'uuid' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      required: ['entity_type', 'entity_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'compose_entity_email',
    description:
      'Send a new email linked to a contact, lead, or client using the current user’s connected mailbox.',
    inputSchema: {
      type: 'object',
      properties: {
        entity_type: { type: 'string', enum: ['contact', 'lead', 'client'] },
        entity_id: { type: 'string', format: 'uuid' },
        to: { type: 'array', items: { type: 'string' }, minItems: 1 },
        cc: { type: 'array', items: { type: 'string' } },
        subject: { type: 'string', minLength: 1 },
        body_text: { type: 'string', minLength: 1 },
        idempotency_key: { type: 'string', minLength: 1, maxLength: 256 },
      },
      required: ['entity_type', 'entity_id', 'to', 'subject', 'body_text'],
      additionalProperties: false,
    },
  },
  {
    name: 'reply_email',
    description:
      'Reply to an existing synced email message using the current user’s connected mailbox.',
    inputSchema: {
      type: 'object',
      properties: {
        message_id: { type: 'string', format: 'uuid' },
        body_text: { type: 'string', minLength: 1 },
        reply_all: { type: 'boolean' },
        idempotency_key: { type: 'string', minLength: 1, maxLength: 256 },
      },
      required: ['message_id', 'body_text'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_invoice_pdf',
    description:
      'Get a branded invoice PDF without a status label, including for drafts. This does not send or change the invoice. The copy can be emailed to the requesting user even if they are not a saved invoice recipient. Pass the returned invoice_pdf object unchanged to send_agent_email to attach a copy. For a direct file download only, include_content returns the PDF as an embedded MCP resource.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        include_content: {
          type: 'boolean',
          description: 'Embed the PDF bytes for download. Omit for email.',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'send_agent_email',
    description:
      'Send email from the Headquarters AI Agent mailbox. To attach an invoice copy, first call get_invoice_pdf and pass its invoice_pdf object. This leaves invoice status unchanged and sends only to the specified recipients. Use send_invoice for normal draft delivery through Invoice email. Requires Agent Email to be configured under Organisation → Integrations. Billing and readonly roles may only email themselves.',
    inputSchema: {
      type: 'object',
      properties: {
        to: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 10,
          description: 'Recipient email address(es).',
        },
        cc: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 10,
          description: 'Optional CC email address(es).',
        },
        subject: { type: 'string', minLength: 1, maxLength: 300 },
        body_text: { type: 'string', minLength: 1, maxLength: 20000 },
        reply_to: { type: 'string', description: 'Optional Reply-To email address.' },
        invoice_pdf: {
          type: 'object',
          description: 'Optional invoice PDF reference returned by get_invoice_pdf.',
          properties: {
            id: { type: 'string', format: 'uuid' },
            number: { type: 'string', minLength: 1 },
            version: { type: 'integer', minimum: 1 },
          },
          required: ['id', 'number', 'version'],
          additionalProperties: false,
        },
      },
      required: ['to', 'subject', 'body_text'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_agent_email_runs',
    description:
      'List recent emails sent by or received/replied to via the organisation’s Headquarters AI Agent mailbox (including subject, recipients, status, timestamps, and a short body preview). Owners and admins see all organisation runs; other roles see only their own.',
    inputSchema: {
      type: 'object',
      properties: {
        direction: {
          type: 'string',
          enum: ['inbound', 'outbound'],
          description: 'Optional filter: outbound (sent by agent) or inbound (emailed to agent).',
        },
        status: {
          type: 'string',
          enum: [
            'sent',
            'replied',
            'ignored',
            'failed',
            'processing',
            'pending_review',
            'denied',
            'sending',
            'delivery_unknown',
          ],
          description: 'Optional status filter.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Maximum number of recent runs to return (default 20).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_documents',
    description:
      'List uploaded documents across the organisation (both the main /documents workspace and files attached to clients, contacts, leads, meetings, or bills), with optional filters by keyword, entity_type, entity_id, or category.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Optional keyword to match against document names and notes.',
        },
        entity_type: {
          type: 'string',
          enum: ['organisation', 'client', 'contact', 'lead', 'meeting', 'bill'],
          description:
            'Optional entity scope filter (use "organisation" for the main /documents workspace).',
        },
        entity_id: {
          type: 'string',
          format: 'uuid',
          description:
            'Optional entity UUID (omitted automatically when entity_type is "organisation").',
        },
        category: {
          type: 'string',
          enum: ['contract', 'proposal', 'invoice', 'receipt', 'transcript', 'recording', 'other'],
          description: 'Optional document category filter.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Maximum number of documents to return (default 50).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_entity_documents',
    description:
      'Browse folders and documents attached to the organisation library (entity_type="organisation", entity_id optional) or to a client, contact, lead, meeting, or bill. Pass folder_id to inspect a subfolder.',
    inputSchema: {
      type: 'object',
      properties: {
        entity_type: {
          type: 'string',
          enum: ['organisation', 'client', 'contact', 'lead', 'meeting', 'bill'],
        },
        entity_id: {
          type: 'string',
          format: 'uuid',
          description:
            'Entity UUID. Optional when entity_type is "organisation" (defaults to the active organisation).',
        },
        folder_id: {
          type: 'string',
          format: 'uuid',
          description: 'Optional subfolder UUID to browse inside.',
        },
      },
      required: ['entity_type'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_document',
    description:
      'Read the extracted text content and metadata of an uploaded document by ID (supports PDF, DOCX, XLSX, PPTX, ODT/ODS/ODP, RTF, TXT, MD, CSV, VTT, EML) so you can inspect and answer questions about it. For long documents, pass offset from next_offset.',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          format: 'uuid',
          description: 'Document UUID (from list_documents, list_entity_documents, or search_crm).',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          description: 'Optional character offset for paginating long documents (default 0).',
        },
        max_chars: {
          type: 'integer',
          minimum: 500,
          maximum: 30000,
          description: 'Maximum characters to return per call (default 20000, max 30000).',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_document_folder',
    description:
      'Create a document folder or nested folder path (idempotent — reuses existing folders along the path and creates any missing ones) under the organisation library (entity_type="organisation", entity_id optional) or a client, contact, lead, meeting, or bill.',
    inputSchema: {
      type: 'object',
      properties: {
        entity_type: {
          type: 'string',
          enum: ['organisation', 'client', 'contact', 'lead', 'meeting', 'bill'],
        },
        entity_id: {
          type: 'string',
          format: 'uuid',
          description:
            'Entity UUID. Optional when entity_type is "organisation" (defaults to the active organisation).',
        },
        name: {
          type: 'string',
          minLength: 1,
          maxLength: 160,
          description: 'Single folder name to create (use folder_path instead for nested paths).',
        },
        folder_path: {
          type: 'string',
          minLength: 1,
          maxLength: 1000,
          description:
            'Slash-delimited folder path to ensure (e.g. "2026/Contracts/Acme"). Creates missing segments automatically.',
        },
        parent_id: {
          type: ['string', 'null'],
          format: 'uuid',
          description: 'Optional parent folder UUID under which to create the folder or path.',
        },
      },
      required: ['entity_type'],
      additionalProperties: false,
    },
  },
  {
    name: 'upload_document',
    description:
      'Upload a document (up to 5 MiB inline via content_text or content_base64) into the organisation library (entity_type="organisation") or a client, contact, lead, meeting, or bill. Pass folder_path (e.g. "Clients/Acme/Proposals") to automatically file into that folder and create any missing folders, or pass folder_id for an existing folder. For files larger than 5 MiB (up to 50 MiB), use create_document_upload_url followed by finalize_document_upload.',
    inputSchema: {
      type: 'object',
      properties: {
        entity_type: {
          type: 'string',
          enum: ['organisation', 'client', 'contact', 'lead', 'meeting', 'bill'],
        },
        entity_id: {
          type: 'string',
          format: 'uuid',
          description:
            'Entity UUID. Optional when entity_type is "organisation" (defaults to the active organisation).',
        },
        name: {
          type: 'string',
          minLength: 1,
          maxLength: 160,
          description:
            'Document filename / display name (e.g. "Q4-Summary.md", "Receipt-104.pdf").',
        },
        category: {
          type: 'string',
          enum: ['contract', 'proposal', 'invoice', 'receipt', 'transcript', 'recording', 'other'],
          description: 'Document category (default "other").',
        },
        mime_type: {
          type: 'string',
          description:
            'MIME type (e.g. "text/markdown", "text/plain", "text/csv", "application/pdf"). Optional when inferable from file extension.',
        },
        notes: {
          type: ['string', 'null'],
          maxLength: 2000,
          description: 'Optional searchable summary or notes attached to the document.',
        },
        folder_id: {
          type: ['string', 'null'],
          format: 'uuid',
          description:
            'Optional existing folder UUID (or parent folder when combined with folder_path).',
        },
        folder_path: {
          type: ['string', 'null'],
          maxLength: 1000,
          description:
            'Optional slash-delimited target folder path (e.g. "Reports/2026/Q4"). Missing folders are created automatically when create_folders is true (default).',
        },
        create_folders: {
          type: 'boolean',
          description:
            'Create missing folders in folder_path automatically (default true). Set false to require existing folders.',
        },
        content_text: {
          type: 'string',
          description:
            'UTF-8 text file content (for TXT, MD, CSV, VTT, EML, etc.). Mutually exclusive with content_base64.',
        },
        content_base64: {
          type: 'string',
          description:
            'Base64-encoded binary file content (up to 5 MiB decoded; e.g. PDF, DOCX, XLSX, PNG, JPEG). Mutually exclusive with content_text.',
        },
      },
      required: ['entity_type', 'name'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_document_upload_url',
    description:
      'Step 1 of 2 for uploading large files (up to 50 MiB) into Headquarters. Resolves/creates folder_path (when provided), registers the upload intent, and returns a 1-hour signed PUT URL. After uploading the raw file bytes to upload.signed_url with the specified Content-Type header, call finalize_document_upload with document.id.',
    inputSchema: {
      type: 'object',
      properties: {
        entity_type: {
          type: 'string',
          enum: ['organisation', 'client', 'contact', 'lead', 'meeting', 'bill'],
        },
        entity_id: {
          type: 'string',
          format: 'uuid',
          description:
            'Entity UUID. Optional when entity_type is "organisation" (defaults to the active organisation).',
        },
        name: { type: 'string', minLength: 1, maxLength: 160 },
        category: {
          type: 'string',
          enum: ['contract', 'proposal', 'invoice', 'receipt', 'transcript', 'recording', 'other'],
        },
        mime_type: {
          type: 'string',
          description: 'Allowed MIME type (optional if inferable from name extension).',
        },
        size_bytes: {
          type: 'integer',
          minimum: 0,
          maximum: 52428800,
          description: 'Exact byte size of the file (up to 52,428,800 bytes / 50 MiB).',
        },
        sha256: {
          type: 'string',
          description: '64-character lowercase hex SHA-256 digest of the file bytes.',
        },
        notes: { type: ['string', 'null'], maxLength: 2000 },
        folder_id: { type: ['string', 'null'], format: 'uuid' },
        folder_path: {
          type: ['string', 'null'],
          maxLength: 1000,
          description:
            'Optional slash-delimited target folder path (missing folders created automatically by default).',
        },
        create_folders: { type: 'boolean' },
      },
      required: ['entity_type', 'name', 'size_bytes', 'sha256'],
      additionalProperties: false,
    },
  },
  {
    name: 'finalize_document_upload',
    description:
      'Step 2 of 2 for large-file uploads started with create_document_upload_url. Verifies the uploaded storage object, size, and SHA-256, and marks the document ready.',
    inputSchema: {
      type: 'object',
      properties: {
        document_id: { type: 'string', format: 'uuid' },
        expected_size_bytes: { type: ['integer', 'null'], minimum: 0 },
        expected_sha256: { type: ['string', 'null'] },
      },
      required: ['document_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'move_document',
    description:
      'Move an existing document link to another folder (by folder_id or folder_path, creating missing folders when create_folders is true, or null for root). Requires link version for If-Match.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid', description: 'Document UUID.' },
        version: { type: 'integer', minimum: 1, description: 'Current document link version.' },
        entity_type: {
          type: 'string',
          enum: ['organisation', 'client', 'contact', 'lead', 'meeting', 'bill'],
        },
        entity_id: {
          type: 'string',
          format: 'uuid',
          description:
            'Entity UUID. Optional when entity_type is "organisation" (defaults to the active organisation).',
        },
        folder_id: {
          type: ['string', 'null'],
          format: 'uuid',
          description: 'Target folder UUID, or null to move to the entity root.',
        },
        folder_path: {
          type: ['string', 'null'],
          maxLength: 1000,
          description: 'Optional slash-delimited target folder path.',
        },
        create_folders: { type: 'boolean' },
      },
      required: ['id', 'version', 'entity_type'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_playbooks',
    description: 'List workflow playbooks configured in the organisation.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        is_active: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_playbook',
    description: 'Get a playbook definition by id.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', format: 'uuid' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_notifications',
    description: 'List recent notifications for the current user.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_assistant_jobs',
    description:
      'List the current user’s scheduled AI Assistant jobs (one-time and recurring) and whether organisation Agent Email is provisioned for email delivery.',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['active', 'paused', 'completed', 'cancelled'],
        },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_assistant_job',
    description:
      'Get details and recent run history of one of the current user’s scheduled AI Assistant jobs.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', format: 'uuid' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_assistant_job',
    description:
      'Schedule a one-time or recurring AI Assistant job for the current user. When the scheduled time arrives, Headquarters runs the prompt with live CRM tools and updates the user in-app (Assistant message + notification) and also via Agent Email when delivery_channel is "auto" (default) and Agent Email is provisioned. For one-time jobs pass schedule_type="once" and ISO-8601 run_at; for recurring jobs pass schedule_type="recurring", frequency (hourly|daily|weekly|monthly|yearly), local_run_time (HH:MM:SS), and optional weekdays (1=Mon..7=Sun), day_of_month (1..31), timezone (IANA).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 160 },
        prompt: {
          type: 'string',
          minLength: 1,
          maxLength: 8000,
          description: 'Instructions for the AI Assistant to run when the job fires.',
        },
        schedule_type: { type: 'string', enum: ['once', 'recurring'] },
        run_at: {
          type: ['string', 'null'],
          description: 'ISO-8601 timestamp with offset (required when schedule_type="once").',
        },
        frequency: {
          type: ['string', 'null'],
          enum: ['hourly', 'daily', 'weekly', 'monthly', 'yearly'],
          description: 'Required when schedule_type="recurring".',
        },
        interval_count: { type: 'integer', minimum: 1, maximum: 365 },
        weekdays: {
          type: ['array', 'null'],
          items: { type: 'integer', minimum: 1, maximum: 7 },
          description: 'ISO weekdays 1 (Mon)–7 (Sun) for weekly jobs.',
        },
        day_of_month: { type: ['integer', 'null'], minimum: 1, maximum: 31 },
        month_of_year: { type: ['integer', 'null'], minimum: 1, maximum: 12 },
        month_end_policy: { type: 'string', enum: ['clamp', 'last_day', 'skip'] },
        local_run_time: { type: 'string', description: 'HH:MM or HH:MM:SS (default 09:00:00).' },
        timezone: {
          type: 'string',
          description: 'IANA timezone (defaults to organisation timezone).',
        },
        start_on: { type: ['string', 'null'], description: 'YYYY-MM-DD' },
        end_on: { type: ['string', 'null'], description: 'YYYY-MM-DD or null' },
        max_occurrences: { type: ['integer', 'null'], minimum: 1 },
        delivery_channel: {
          type: 'string',
          enum: ['auto', 'in_app', 'email', 'both'],
          description:
            'auto (default: in-app message + notification, plus Agent Email if provisioned), in_app, email, or both.',
        },
        thread_mode: {
          type: 'string',
          enum: ['reuse_thread', 'new_thread'],
          description:
            'Reuse one Assistant thread across runs (default for recurring) or start a new thread each run.',
        },
      },
      required: ['name', 'prompt', 'schedule_type'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_assistant_job',
    description:
      'Update, pause, resume, or cancel a scheduled AI Assistant job. Requires version for If-Match.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        version: { type: 'integer', minimum: 1 },
        name: { type: 'string', minLength: 1, maxLength: 160 },
        prompt: { type: 'string', minLength: 1, maxLength: 8000 },
        schedule_type: { type: 'string', enum: ['once', 'recurring'] },
        status: { type: 'string', enum: ['active', 'paused', 'cancelled'] },
        run_at: { type: ['string', 'null'] },
        frequency: {
          type: ['string', 'null'],
          enum: ['hourly', 'daily', 'weekly', 'monthly', 'yearly'],
        },
        interval_count: { type: 'integer', minimum: 1, maximum: 365 },
        weekdays: { type: ['array', 'null'], items: { type: 'integer', minimum: 1, maximum: 7 } },
        day_of_month: { type: ['integer', 'null'], minimum: 1, maximum: 31 },
        month_of_year: { type: ['integer', 'null'], minimum: 1, maximum: 12 },
        month_end_policy: { type: 'string', enum: ['clamp', 'last_day', 'skip'] },
        local_run_time: { type: 'string' },
        timezone: { type: 'string' },
        start_on: { type: ['string', 'null'] },
        end_on: { type: ['string', 'null'] },
        max_occurrences: { type: ['integer', 'null'], minimum: 1 },
        delivery_channel: { type: 'string', enum: ['auto', 'in_app', 'email', 'both'] },
        thread_mode: { type: 'string', enum: ['reuse_thread', 'new_thread'] },
      },
      required: ['id', 'version'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_assistant_job',
    description:
      'Delete/cancel one of the current user’s scheduled AI Assistant jobs. Requires version for If-Match.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        version: { type: 'integer', minimum: 1 },
      },
      required: ['id', 'version'],
      additionalProperties: false,
    },
  },
  {
    name: 'ask_ai_assistant',
    description:
      'Ask the Headquarters AI Business Assistant to handle a request using live CRM data — including composing and sending an email from the organisation’s provisioned Agent Email mailbox when asked. Pass your instructions in prompt, optional background details in context, and an optional thread_id from a prior call to continue the same conversation. Exchanges are saved to an Assistant thread in Headquarters and trigger a bell notification when an email is sent. Available to owner, admin, and member API keys.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          minLength: 1,
          maxLength: 8000,
          description:
            'What you want the Headquarters AI Assistant to do or answer (e.g. "Email Acme Corp thanking them for today’s call and summarizing the next steps in context").',
        },
        context: {
          type: ['string', 'null'],
          maxLength: 16000,
          description:
            'Optional extra background context, recipient hints, notes, or key points to include.',
        },
        thread_id: {
          type: ['string', 'null'],
          format: 'uuid',
          description:
            'Optional Assistant thread UUID returned by a previous ask_ai_assistant call to continue that conversation.',
        },
        title: {
          type: ['string', 'null'],
          maxLength: 160,
          description:
            'Optional short title for the Headquarters Assistant thread (only used when starting a new thread).',
        },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
]

function sanitizeSearchToken(raw: string): string {
  // Strip PostgREST filter delimiters and wildcard characters before wrapping in %...%.
  return raw.replace(/[%_,()\\]/g, ' ').replace(/\s+/g, ' ').trim()
}

function optionalQuery(args: Record<string, unknown>, keys: string[]): string {
  const params = new URLSearchParams()
  for (const key of keys) {
    const value = args[key]
    if (value === undefined || value === null) continue
    params.set(key, String(value))
  }
  const qs = params.toString()
  return qs ? `?${qs}` : ''
}

function syntheticRequest(
  method: string,
  pathWithQuery: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Request {
  const headers = new Headers({
    'content-type': 'application/json',
    ...(extraHeaders ?? {}),
  })
  return new Request(`http://mcp.local${pathWithQuery}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

function toolSuccess(payload: unknown): Record<string, unknown> {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    isError: false,
  }
}

async function toolResultFromHttp(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text()
  let payload: unknown = null
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = { raw: text }
    }
  }
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    isError: !response.ok,
  }
}

function requireString(args: Record<string, unknown>, field: string): string {
  const value = args[field]
  if (typeof value !== 'string' || value.trim().length < 1) {
    throw new ApiError(400, 'VALIDATION_ERROR', `${field} is required`, { [field]: 'Required' })
  }
  return value.trim()
}

function requireVersion(args: Record<string, unknown>): number {
  const version = args.version
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'version must be a positive integer', {
      version: 'Required positive integer',
    })
  }
  return version
}

function resolveIdempotencyKey(args: Record<string, unknown>): string {
  const provided = args.idempotency_key
  if (typeof provided === 'string' && provided.trim()) return provided.trim()
  return crypto.randomUUID()
}

function textToTiptapDoc(text: string): Record<string, unknown> {
  const paragraphs = text.split(/\r?\n/).map((line) =>
    line.length > 0
      ? { type: 'paragraph', content: [{ type: 'text', text: line }] }
      : { type: 'paragraph' }
  )
  return { type: 'doc', content: paragraphs.length > 0 ? paragraphs : [{ type: 'paragraph' }] }
}

async function runSearchCrm(
  auth: McpActorAuth,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const rawQuery = requireString(args, 'query')
  const cleaned = sanitizeSearchToken(rawQuery)
  if (!cleaned) {
    return {
      content: [{ type: 'text', text: JSON.stringify({ query: rawQuery, total: 0, results: {} }) }],
      structuredContent: { query: rawQuery, total: 0, results: {} },
      isError: false,
    }
  }
  const pattern = `%${cleaned}%`
  const perType = typeof args.limit_per_type === 'number' && Number.isInteger(args.limit_per_type)
    ? Math.max(1, Math.min(20, args.limit_per_type))
    : 8

  const isBilling = auth.membership.role === 'billing'
  const allowedByRole = new Set<string>(
    isBilling ? ['clients', 'vendors', 'invoices', 'bills', 'products', 'documents'] : [
      'contacts',
      'clients',
      'leads',
      'projects',
      'tasks',
      'invoices',
      'quotes',
      'bills',
      'vendors',
      'products',
      'meetings',
      'documents',
      ...(auth.actorType === 'user' ? ['notes'] : []),
    ],
  )
  const requested = Array.isArray(args.types) && args.types.length > 0
    ? args.types.filter((t): t is string => typeof t === 'string' && allowedByRole.has(t))
    : Array.from(allowedByRole)

  const { db, orgId } = auth
  const results: Record<string, unknown[]> = {}

  await Promise.all(
    requested.map(async (kind) => {
      switch (kind) {
        case 'contacts': {
          const { data } = await db
            .from('contacts')
            .select('id,display_name,primary_email,company_name,job_title,lifecycle_status,version')
            .eq('org_id', orgId)
            .is('deleted_at', null)
            .or(
              `display_name.ilike.${pattern},primary_email.ilike.${pattern},company_name.ilike.${pattern}`,
            )
            .limit(perType)
          if (data?.length) results.contacts = data
          break
        }
        case 'clients': {
          const { data } = await db
            .from('clients')
            .select('id,name,primary_email,industry,status,default_currency,version')
            .eq('org_id', orgId)
            .is('deleted_at', null)
            .or(`name.ilike.${pattern},primary_email.ilike.${pattern},industry.ilike.${pattern}`)
            .limit(perType)
          if (data?.length) results.clients = data
          break
        }
        case 'leads': {
          const { data } = await db
            .from('leads')
            .select('id,name,company_name,primary_email,stage,value_cents,currency,version')
            .eq('org_id', orgId)
            .is('deleted_at', null)
            .or(
              `name.ilike.${pattern},company_name.ilike.${pattern},primary_email.ilike.${pattern}`,
            )
            .limit(perType)
          if (data?.length) results.leads = data
          break
        }
        case 'projects': {
          const { data } = await db
            .from('projects')
            .select('id,name,status,client_id,due_on,version')
            .eq('org_id', orgId)
            .is('deleted_at', null)
            .or(`name.ilike.${pattern},description.ilike.${pattern}`)
            .limit(perType)
          if (data?.length) results.projects = data
          break
        }
        case 'tasks': {
          const { data } = await db
            .from('tasks')
            .select('id,title,status,priority,due_at,assignee_membership_id,version')
            .eq('org_id', orgId)
            .is('deleted_at', null)
            .or(`title.ilike.${pattern},description.ilike.${pattern}`)
            .limit(perType)
          if (data?.length) results.tasks = data
          break
        }
        case 'invoices': {
          const { data } = await db
            .from('invoices')
            .select(
              'id,number,status,client_id,total_cents,balance_due_cents,currency,due_on,version',
            )
            .eq('org_id', orgId)
            .is('deleted_at', null)
            .or(`number.ilike.${pattern},notes.ilike.${pattern}`)
            .limit(perType)
          if (data?.length) results.invoices = data
          break
        }
        case 'quotes': {
          const { data } = await db
            .from('quotes')
            .select('id,number,title,status,client_id,total_cents,currency,valid_until,version')
            .eq('org_id', orgId)
            .is('deleted_at', null)
            .or(`number.ilike.${pattern},title.ilike.${pattern}`)
            .limit(perType)
          if (data?.length) results.quotes = data
          break
        }
        case 'bills': {
          const { data } = await db
            .from('bills')
            .select(
              'id,number,vendor_reference,status,vendor_id,total_cents,balance_due_cents,currency,due_on,version',
            )
            .eq('org_id', orgId)
            .is('deleted_at', null)
            .or(`number.ilike.${pattern},vendor_reference.ilike.${pattern},notes.ilike.${pattern}`)
            .limit(perType)
          if (data?.length) results.bills = data
          break
        }
        case 'vendors': {
          const { data } = await db
            .from('vendors')
            .select('id,name,primary_email,status,default_currency,version')
            .eq('org_id', orgId)
            .is('deleted_at', null)
            .or(`name.ilike.${pattern},primary_email.ilike.${pattern}`)
            .limit(perType)
          if (data?.length) results.vendors = data
          break
        }
        case 'products': {
          const { data } = await db
            .from('products')
            .select('id,sku,name,unit_price_cents,currency,status,product_type,version')
            .eq('org_id', orgId)
            .is('deleted_at', null)
            .or(`sku.ilike.${pattern},name.ilike.${pattern},description.ilike.${pattern}`)
            .limit(perType)
          if (data?.length) results.products = data
          break
        }
        case 'meetings': {
          const { data } = await db
            .from('meetings')
            .select('id,title,status,starts_at,ends_at,location,version')
            .eq('org_id', orgId)
            .is('deleted_at', null)
            .or(`title.ilike.${pattern},location.ilike.${pattern}`)
            .limit(perType)
          if (data?.length) results.meetings = data
          break
        }
        case 'documents': {
          const matched = await listDocumentsForMcp(
            db,
            orgId,
            auth.membership.role,
            { query: cleaned, limit: perType },
            'search_crm',
          ).catch(() => ({ data: [] }))
          if (matched.data.length) results.documents = matched.data
          break
        }
        case 'notes': {
          const { data } = await db
            .from('notes')
            .select('id,title,body_text,pinned,updated_at,version')
            .eq('org_id', orgId)
            .eq('owner_membership_id', auth.membership.id)
            .is('deleted_at', null)
            .or(`title.ilike.${pattern},body_text.ilike.${pattern}`)
            .limit(perType)
          if (data?.length) {
            results.notes = data.map((n) => ({
              ...n,
              body_text: typeof n.body_text === 'string' ? n.body_text.slice(0, 240) : '',
            }))
          }
          break
        }
      }
    }),
  )

  const total = Object.values(results).reduce((sum, arr) => sum + arr.length, 0)
  const payload = { query: rawQuery, total, results }
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    isError: false,
  }
}

function invoiceActor(auth: McpActorAuth) {
  if (auth.actorType === 'user') return null
  if (!auth.userId) throw new ApiError(403, 'FORBIDDEN', 'Invoice PDFs require a user-backed actor')
  return auth.userId
}

async function resolveAgentInvoicePdf(
  auth: McpActorAuth,
  value: unknown,
  requestId: string,
) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Use the invoice_pdf returned by get_invoice_pdf')
  }
  const ref = value as Record<string, unknown>
  const id = parseUuid(requireString(ref, 'id'), 'id')
  const expected = { number: requireString(ref, 'number'), version: requireVersion(ref) }
  return await getInvoicePdfCopy(auth.db, auth.orgId, id, requestId, invoiceActor(auth), expected)
}

/**
 * Returns `null` if `name` is not handled here (so `mcp.ts` falls through to unknown tool).
 */
export async function callExtendedTool(
  auth: McpActorAuth,
  name: string,
  args: Record<string, unknown>,
  requestId: string,
  getService: typeof serviceRoleDb = serviceRoleDb,
): Promise<Record<string, unknown> | null> {
  const { db, orgId, membership } = auth
  const role = membership.role

  switch (name) {
    case 'search_crm':
      return await runSearchCrm(auth, args)

    case 'get_dashboard_summary': {
      const response = await handleDashboardSummary(
        syntheticRequest('GET', '/api/v1/dashboard/summary'),
        db,
        '/api/v1/dashboard/summary',
        orgId,
        role,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'list_org_members': {
      const { data: directory, error: dirError } = await db.rpc('list_org_member_directory', {
        p_org_id: orgId,
      })
      if (!dirError && Array.isArray(directory)) {
        return toolSuccess({ data: directory })
      }
      const response = await handleOrgMembers(
        syntheticRequest('GET', '/api/v1/me/org-members'),
        db,
        '/api/v1/me/org-members',
        orgId,
        role,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'get_org_config': {
      const response = await handleOrganisationConfiguration(
        syntheticRequest('GET', '/api/v1/organisation/configuration'),
        db,
        '/api/v1/organisation/configuration',
        orgId,
        role,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'list_tax_rates': {
      const path = `/api/v1/tax-rates${optionalQuery(args, ['limit'])}`
      const response = await handleTaxRates(
        syntheticRequest('GET', path),
        db,
        '/api/v1/tax-rates',
        orgId,
        role,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'list_org_timeline': {
      const path = `/api/v1/timeline-events${optionalQuery(args, ['limit', 'cursor'])}`
      const response = await handleOrgTimelineEvents(
        syntheticRequest('GET', path),
        db,
        '/api/v1/timeline-events',
        orgId,
        role,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'list_entity_timeline': {
      const entityType = requireString(args, 'entity_type')
      const entityId = parseUuid(requireString(args, 'entity_id'), 'entity_id')
      const basePath = `/api/v1/entities/${entityType}/${entityId}/timeline-events`
      const pathWithQuery = `${basePath}${optionalQuery(args, ['limit'])}`
      const actor = auth.actorType === 'api_key' && auth.apiKeyId
        ? { actorType: 'api_key' as const, apiKeyId: auth.apiKeyId }
        : { actorType: 'user' as const }
      const response = await handleTimelineEvents(
        syntheticRequest('GET', pathWithQuery),
        db,
        basePath,
        orgId,
        role,
        auth.userId,
        requestId,
        actor,
      )
      return await toolResultFromHttp(response)
    }

    case 'convert_lead': {
      if (role === 'billing') {
        throw new ApiError(403, 'FORBIDDEN', 'Billing members cannot access leads')
      }
      if (role === 'readonly') {
        throw new ApiError(403, 'FORBIDDEN', 'Readonly members cannot convert leads')
      }
      const id = parseUuid(requireString(args, 'id'), 'id')
      const version = requireVersion(args)
      const { id: _id, version: _version, ...body } = args
      const path = `/api/v1/leads/${id}/convert`
      const response = await handleLeads(
        syntheticRequest('POST', path, body, { 'if-match': `"${version}"` }),
        db,
        path,
        orgId,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'list_vendors': {
      const path = `/api/v1/vendors${optionalQuery(args, ['limit', 'cursor', 'status'])}`
      const response = await handleVendors(
        syntheticRequest('GET', path),
        db,
        '/api/v1/vendors',
        orgId,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'get_vendor': {
      const id = parseUuid(requireString(args, 'id'), 'id')
      const path = `/api/v1/vendors/${id}`
      const response = await handleVendors(
        syntheticRequest('GET', path),
        db,
        path,
        orgId,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'create_vendor': {
      if (role === 'billing' || role === 'readonly') {
        throw new ApiError(403, 'FORBIDDEN', 'This membership cannot modify vendors')
      }
      const response = await handleVendors(
        syntheticRequest('POST', '/api/v1/vendors', args),
        db,
        '/api/v1/vendors',
        orgId,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'update_vendor': {
      if (role === 'billing' || role === 'readonly') {
        throw new ApiError(403, 'FORBIDDEN', 'This membership cannot modify vendors')
      }
      const id = parseUuid(requireString(args, 'id'), 'id')
      const version = requireVersion(args)
      const { id: _id, version: _version, ...patch } = args
      const path = `/api/v1/vendors/${id}`
      const response = await handleVendors(
        syntheticRequest('PATCH', path, patch, { 'if-match': `"${version}"` }),
        db,
        path,
        orgId,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'list_bills': {
      const path = `/api/v1/bills${optionalQuery(args, ['limit', 'cursor', 'status', 'vendor_id'])}`
      const response = await handleBills(
        syntheticRequest('GET', path),
        db,
        '/api/v1/bills',
        orgId,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'get_bill': {
      const id = parseUuid(requireString(args, 'id'), 'id')
      const path = `/api/v1/bills/${id}`
      const response = await handleBills(
        syntheticRequest('GET', path),
        db,
        path,
        orgId,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'create_bill': {
      if (role === 'billing' || role === 'readonly') {
        throw new ApiError(403, 'FORBIDDEN', 'This membership cannot modify bills')
      }
      const response = await handleBills(
        syntheticRequest('POST', '/api/v1/bills', args),
        db,
        '/api/v1/bills',
        orgId,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'update_bill': {
      if (role === 'billing' || role === 'readonly') {
        throw new ApiError(403, 'FORBIDDEN', 'This membership cannot modify bills')
      }
      const id = parseUuid(requireString(args, 'id'), 'id')
      const version = requireVersion(args)
      const { id: _id, version: _version, ...patch } = args
      const path = `/api/v1/bills/${id}`
      const response = await handleBills(
        syntheticRequest('PATCH', path, patch, { 'if-match': `"${version}"` }),
        db,
        path,
        orgId,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'list_recurring_invoices': {
      const path = `/api/v1/recurring-invoice-schedules${
        optionalQuery(args, ['limit', 'cursor', 'status'])
      }`
      const response = await handleRecurringInvoices(
        syntheticRequest('GET', path),
        db,
        '/api/v1/recurring-invoice-schedules',
        orgId,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'get_recurring_invoice': {
      const id = parseUuid(requireString(args, 'id'), 'id')
      const path = `/api/v1/recurring-invoice-schedules/${id}`
      const response = await handleRecurringInvoices(
        syntheticRequest('GET', path),
        db,
        path,
        orgId,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'create_recurring_invoice': {
      if (role === 'billing' || role === 'readonly') {
        throw new ApiError(403, 'FORBIDDEN', 'This membership cannot modify recurring schedules')
      }
      const response = await handleRecurringInvoices(
        syntheticRequest('POST', '/api/v1/recurring-invoice-schedules', args),
        db,
        '/api/v1/recurring-invoice-schedules',
        orgId,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'update_recurring_invoice': {
      if (role === 'billing' || role === 'readonly') {
        throw new ApiError(403, 'FORBIDDEN', 'This membership cannot modify recurring schedules')
      }
      const id = parseUuid(requireString(args, 'id'), 'id')
      const version = requireVersion(args)
      const { id: _id, version: _version, ...patch } = args
      const path = `/api/v1/recurring-invoice-schedules/${id}`
      const response = await handleRecurringInvoices(
        syntheticRequest('PATCH', path, patch, { 'if-match': `"${version}"` }),
        db,
        path,
        orgId,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'activate_recurring_invoice':
    case 'pause_recurring_invoice':
    case 'resume_recurring_invoice':
    case 'cancel_recurring_invoice': {
      if (role === 'billing' || role === 'readonly') {
        throw new ApiError(403, 'FORBIDDEN', 'This membership cannot modify recurring schedules')
      }
      const command = name.replace('_recurring_invoice', '')
      const id = parseUuid(requireString(args, 'id'), 'id')
      const version = requireVersion(args)
      const path = `/api/v1/recurring-invoice-schedules/${id}/${command}`
      const response = await handleRecurringInvoices(
        syntheticRequest('POST', path, {}, {
          'if-match': `"${version}"`,
          'idempotency-key': resolveIdempotencyKey(args),
        }),
        db,
        path,
        orgId,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'list_notes': {
      if (auth.actorType === 'api_key') {
        throw new ApiError(403, 'FORBIDDEN', 'API keys cannot access private notes')
      }
      if (role === 'billing') {
        throw new ApiError(403, 'FORBIDDEN', 'Billing members cannot access notes')
      }
      const path = `/api/v1/notes${optionalQuery(args, ['limit', 'q', 'pinned'])}`
      const response = await handleNotes(
        syntheticRequest('GET', path),
        db,
        '/api/v1/notes',
        orgId,
        role,
        membership.id,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'get_note': {
      if (auth.actorType === 'api_key') {
        throw new ApiError(403, 'FORBIDDEN', 'API keys cannot access private notes')
      }
      if (role === 'billing') {
        throw new ApiError(403, 'FORBIDDEN', 'Billing members cannot access notes')
      }
      const id = parseUuid(requireString(args, 'id'), 'id')
      const path = `/api/v1/notes/${id}`
      const response = await handleNotes(
        syntheticRequest('GET', path),
        db,
        path,
        orgId,
        role,
        membership.id,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'create_note': {
      if (auth.actorType === 'api_key') {
        throw new ApiError(403, 'FORBIDDEN', 'API keys cannot access private notes')
      }
      if (role === 'billing' || role === 'readonly') {
        throw new ApiError(403, 'FORBIDDEN', 'This membership cannot create notes')
      }
      const bodyText = typeof args.body_text === 'string' ? args.body_text : ''
      const payload = {
        title: requireString(args, 'title'),
        body: textToTiptapDoc(bodyText),
        ...(typeof args.color === 'string' ? { color: args.color } : {}),
        ...(typeof args.pinned === 'boolean' ? { pinned: args.pinned } : {}),
      }
      const response = await handleNotes(
        syntheticRequest('POST', '/api/v1/notes', payload),
        db,
        '/api/v1/notes',
        orgId,
        role,
        membership.id,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'update_note': {
      if (auth.actorType === 'api_key') {
        throw new ApiError(403, 'FORBIDDEN', 'API keys cannot access private notes')
      }
      if (role === 'billing' || role === 'readonly') {
        throw new ApiError(403, 'FORBIDDEN', 'This membership cannot update notes')
      }
      const id = parseUuid(requireString(args, 'id'), 'id')
      const version = requireVersion(args)
      const patch: Record<string, unknown> = {}
      if (typeof args.title === 'string') patch.title = args.title
      if (typeof args.body_text === 'string') patch.body = textToTiptapDoc(args.body_text)
      if (typeof args.color === 'string') patch.color = args.color
      if (typeof args.pinned === 'boolean') patch.pinned = args.pinned
      const path = `/api/v1/notes/${id}`
      const response = await handleNotes(
        syntheticRequest('PATCH', path, patch, { 'if-match': `"${version}"` }),
        db,
        path,
        orgId,
        role,
        membership.id,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'list_my_emails': {
      if (auth.actorType === 'api_key') {
        throw new ApiError(403, 'FORBIDDEN', 'API keys cannot access personal email inbox')
      }
      const path = `/api/v1/me/email-messages${optionalQuery(args, ['limit'])}`
      const response = await listMyEmailMessages(
        syntheticRequest('GET', path),
        db,
        orgId,
        role,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'list_entity_emails': {
      if (role === 'billing') {
        throw new ApiError(403, 'FORBIDDEN', 'Billing members cannot access entity email')
      }
      const entityType = requireString(args, 'entity_type') as 'contact' | 'lead' | 'client'
      if (!['contact', 'lead', 'client'].includes(entityType)) {
        throw new ApiError(422, 'VALIDATION_ERROR', 'entity_type must be contact, lead, or client')
      }
      const entityId = parseUuid(requireString(args, 'entity_id'), 'entity_id')
      const limit = parseLimit(args.limit !== undefined ? String(args.limit) : null)
      const response = await listEntityEmailMessages(
        db,
        orgId,
        entityType,
        entityId,
        requestId,
        limit,
      )
      return await toolResultFromHttp(response)
    }

    case 'compose_entity_email': {
      if (auth.actorType === 'api_key') {
        throw new ApiError(403, 'FORBIDDEN', 'API keys cannot send personal mailbox emails')
      }
      if (role === 'billing' || role === 'readonly') {
        throw new ApiError(403, 'FORBIDDEN', 'This membership cannot send emails')
      }
      const entityType = requireString(args, 'entity_type') as 'contact' | 'lead' | 'client'
      if (!['contact', 'lead', 'client'].includes(entityType)) {
        throw new ApiError(422, 'VALIDATION_ERROR', 'entity_type must be contact, lead, or client')
      }
      const entityId = parseUuid(requireString(args, 'entity_id'), 'entity_id')
      const body = {
        to: args.to,
        ...(Array.isArray(args.cc) ? { cc: args.cc } : {}),
        subject: requireString(args, 'subject'),
        body_text: requireString(args, 'body_text'),
      }
      const path = `/api/v1/${entityType}s/${entityId}/email-messages`
      const response = await composeEntityEmailMessage(
        syntheticRequest('POST', path, body, { 'idempotency-key': resolveIdempotencyKey(args) }),
        db,
        orgId,
        entityType,
        entityId,
        role,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'reply_email': {
      if (auth.actorType === 'api_key') {
        throw new ApiError(403, 'FORBIDDEN', 'API keys cannot reply to personal mailbox emails')
      }
      if (role === 'billing' || role === 'readonly') {
        throw new ApiError(403, 'FORBIDDEN', 'This membership cannot reply to emails')
      }
      const messageId = parseUuid(requireString(args, 'message_id'), 'message_id')
      const path = `/api/v1/email-messages/${messageId}/reply`
      const body = {
        body_text: requireString(args, 'body_text'),
        ...(typeof args.reply_all === 'boolean' ? { reply_all: args.reply_all } : {}),
      }
      const response = await handleEmailMessages(
        syntheticRequest('POST', path, body, { 'idempotency-key': resolveIdempotencyKey(args) }),
        db,
        path,
        orgId,
        role,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'get_invoice_pdf': {
      const id = parseUuid(requireString(args, 'id'), 'id')
      const pdf = await getInvoicePdfCopy(db, orgId, id, requestId, invoiceActor(auth))
      const result = toolSuccess({
        invoice_pdf: pdf.invoice_pdf,
        status: pdf.status,
        filename: pdf.filename,
        content_type: pdf.contentType,
        size_bytes: pdf.bytes.length,
      })
      if (args.include_content === true) {
        result.content = [...(result.content as unknown[]), {
          type: 'resource',
          resource: {
            uri: `invoice-pdf://${orgId}/${id}/${pdf.invoice_pdf.version}/${pdf.filename}`,
            mimeType: pdf.contentType,
            blob: Buffer.from(pdf.bytes).toString('base64'),
          },
        }]
      }
      return result
    }

    case 'send_agent_email': {
      if (auth.actorType === 'api_key' && !auth.allowDelegatedAgentEmail) {
        throw new ApiError(
          403,
          'FORBIDDEN',
          'Autonomous runs cannot invoke send_agent_email directly',
        )
      }
      const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
      const parseEmailList = (raw: unknown, field: string, required: boolean): string[] => {
        if (raw == null) {
          if (required) {
            throw new ApiError(422, 'VALIDATION_ERROR', `${field} is required`, {
              [field]: 'Required',
            })
          }
          return []
        }
        const arr = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : null
        if (!arr) {
          throw new ApiError(422, 'VALIDATION_ERROR', `${field} must be an array of emails`, {
            [field]: 'Must be an array',
          })
        }
        const out: string[] = []
        const seen = new Set<string>()
        for (const item of arr) {
          if (typeof item !== 'string') continue
          const cleaned = item.trim().toLowerCase()
          if (!cleaned) continue
          if (!emailRe.test(cleaned) || cleaned.length > 320) {
            throw new ApiError(422, 'VALIDATION_ERROR', `Invalid email in ${field}: ${cleaned}`, {
              [field]: `"${cleaned}" is not a valid email address`,
            })
          }
          if (seen.has(cleaned)) continue
          seen.add(cleaned)
          out.push(cleaned)
        }
        if (required && out.length === 0) {
          throw new ApiError(
            422,
            'VALIDATION_ERROR',
            `${field} must include at least one recipient`,
            {
              [field]: 'At least one email address is required',
            },
          )
        }
        if (out.length > 10) {
          throw new ApiError(422, 'VALIDATION_ERROR', `${field} supports at most 10 recipients`, {
            [field]: 'Maximum 10 recipients',
          })
        }
        return out
      }

      const to = parseEmailList(args.to, 'to', true)
      const cc = parseEmailList(args.cc, 'cc', false)
      const subject = requireString(args, 'subject').slice(0, 300)
      const bodyText = requireString(args, 'body_text').slice(0, 20000)
      let replyTo: string | null = null
      if (typeof args.reply_to === 'string' && args.reply_to.trim()) {
        const cleaned = args.reply_to.trim().toLowerCase()
        if (!emailRe.test(cleaned) || cleaned.length > 320) {
          throw new ApiError(422, 'VALIDATION_ERROR', 'reply_to must be a valid email address', {
            reply_to: 'Must be a valid email address',
          })
        }
        replyTo = cleaned
      }

      if (role === 'billing' || role === 'readonly') {
        const { data: dir } = await db.rpc('list_org_member_directory', { p_org_id: orgId })
        const rows = Array.isArray(dir) ? (dir as Array<Record<string, unknown>>) : []
        const selfRow = rows.find((r) => r.user_id === auth.userId)
        const selfEmail = typeof selfRow?.email === 'string'
          ? selfRow.email.trim().toLowerCase()
          : ''
        const allRecipients = [...to, ...cc]
        if (!selfEmail || allRecipients.some((addr) => addr !== selfEmail)) {
          throw new ApiError(
            403,
            'FORBIDDEN',
            'Your role may only use send_agent_email to email yourself',
          )
        }
      }

      const pdf = args.invoice_pdf !== undefined
        ? await resolveAgentInvoicePdf(auth, args.invoice_pdf, requestId)
        : undefined

      const service = getService()
      const resolved = await resolveOrgAgentEmailAuth(service, orgId)
      if (!resolved || resolved.creds.status !== 'active') {
        throw new ApiError(
          409,
          'CONFLICT',
          'Headquarters Agent Email is not configured or active. Ask an Owner or Admin to configure it under Organisation → Integrations → Agent email.',
        )
      }
      const { creds, smtpAuth } = resolved

      const validMembershipId =
        auth.membership.id && auth.membership.id !== '00000000-0000-4000-8000-000000000000'
          ? auth.membership.id
          : null

      const insertRun = async (row: Record<string, unknown>): Promise<string | null> => {
        const { data, error } = await service
          .from('org_agent_email_runs')
          .insert(row)
          .select('id')
          .maybeSingle()
        if (!error) return data?.id ?? null
        if ('body_preview' in row) {
          const { body_preview: _drop, ...fallbackRow } = row
          const { data: fallbackData } = await service
            .from('org_agent_email_runs')
            .insert(fallbackRow)
            .select('id')
            .maybeSingle()
          return fallbackData?.id ?? null
        }
        return null
      }

      const messageId = generateOutboundMessageId(creds.email_address)
      try {
        await sendSmtpMail({
          host: creds.smtp_host,
          port: creds.smtp_port,
          security: creds.smtp_security,
          auth: smtpAuth,
          from: formatAgentFromHeader(creds),
          to,
          cc,
          replyTo: replyTo ?? creds.reply_to ?? creds.email_address,
          subject,
          bodyText,
          attachments: pdf
            ? [{ filename: pdf.filename, contentType: pdf.contentType, bytes: pdf.bytes }]
            : undefined,
          messageId,
        })
      } catch (err) {
        const detail = err instanceof SmtpSendError ? err.message : 'SMTP delivery failed'
        await insertRun({
          org_id: orgId,
          account_id: creds.id,
          direction: 'outbound',
          sender_email: creds.email_address,
          recipient_emails: [...to, ...cc],
          matched_membership_id: validMembershipId,
          matched_role: role,
          subject,
          body_preview: bodyText.trim().slice(0, 1000) || null,
          status: 'failed',
          error_message: detail.slice(0, 500),
          completed_at: new Date().toISOString(),
        })
        throw new ApiError(502, 'UPSTREAM_ERROR', `Failed to send agent email: ${detail}`)
      }

      const emailRunId = await insertRun({
        org_id: orgId,
        account_id: creds.id,
        direction: 'outbound',
        outbound_message_id: messageId,
        sender_email: creds.email_address,
        recipient_emails: [...to, ...cc],
        matched_membership_id: validMembershipId,
        matched_role: role,
        subject,
        body_preview: bodyText.trim().slice(0, 1000) || null,
        status: 'sent',
        tool_calls_used: pdf ? ['get_invoice_pdf', 'send_agent_email'] : ['send_agent_email'],
        completed_at: new Date().toISOString(),
      })

      return toolSuccess({
        sent: true,
        ...(emailRunId ? { email_run_id: emailRunId } : {}),
        from: creds.email_address,
        to,
        ...(cc.length > 0 ? { cc } : {}),
        subject,
        message_id: messageId,
        ...(pdf
          ? { attachment: pdf.filename, invoice_pdf: pdf.invoice_pdf, invoice_status: pdf.status }
          : {}),
      })
    }

    case 'list_agent_email_runs': {
      const rawLimit = typeof args.limit === 'number' && Number.isInteger(args.limit)
        ? args.limit
        : 20
      const limit = Math.min(Math.max(rawLimit, 1), 50)
      const direction = typeof args.direction === 'string' &&
          (args.direction === 'inbound' || args.direction === 'outbound')
        ? args.direction
        : null
      const statuses = [
        'sent',
        'replied',
        'ignored',
        'failed',
        'processing',
        'pending_review',
        'denied',
        'sending',
        'delivery_unknown',
      ] as const
      const status = statuses.find((value) => value === args.status)

      const baseCols =
        'id,direction,sender_email,recipient_emails,matched_membership_id,matched_role,subject,status,ignore_reason,error_message,tool_calls_used,blocked_tools,assistant_thread_id,created_at,completed_at'
      const buildQuery = (cols: string) => {
        let q = db
          .from('org_agent_email_runs')
          .select(cols)
          .eq('org_id', orgId)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .limit(limit)
        if (role !== 'owner' && role !== 'admin') {
          q = q.eq('matched_membership_id', auth.membership.id)
        }
        if (direction) q = q.eq('direction', direction)
        if (status) q = q.eq('status', status)
        return q
      }

      let { data, error } = await buildQuery(`${baseCols},body_preview`)
      if (error) {
        const fallback = await buildQuery(baseCols)
        data = fallback.data
        error = fallback.error
      }
      if (error) {
        throw new ApiError(500, 'INTERNAL_ERROR', 'Could not load agent email history')
      }
      return toolSuccess({
        data: Array.isArray(data) ? data : [],
        scope: role === 'owner' || role === 'admin' ? 'organisation' : 'own',
      })
    }

    case 'list_documents': {
      const payload = await listDocumentsForMcp(
        db,
        orgId,
        role,
        {
          query: typeof args.query === 'string' ? args.query : undefined,
          entityType: typeof args.entity_type === 'string' ? args.entity_type : undefined,
          entityId: typeof args.entity_id === 'string' ? args.entity_id : undefined,
          category: typeof args.category === 'string' ? args.category : undefined,
          limit: typeof args.limit === 'number' ? args.limit : undefined,
        },
        requestId,
      )
      return toolSuccess(payload)
    }

    case 'list_entity_documents': {
      const entityType = requireString(args, 'entity_type')
      const rawEntityId = typeof args.entity_id === 'string' && args.entity_id.trim()
        ? args.entity_id.trim()
        : entityType === 'organisation'
        ? orgId
        : ''
      const entityId = parseUuid(rawEntityId || null, 'entity_id')
      const folderQuery = typeof args.folder_id === 'string' && args.folder_id.trim()
        ? `?folder_id=${encodeURIComponent(parseUuid(args.folder_id.trim(), 'folder_id'))}`
        : ''
      const basePath = `/api/v1/entities/${entityType}/${entityId}/documents`
      const response = await handleDocuments(
        syntheticRequest('GET', `${basePath}${folderQuery}`),
        db,
        basePath,
        orgId,
        role,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'read_document': {
      const id = parseUuid(requireString(args, 'id'), 'id')
      const payload = await readDocumentForMcp(
        db,
        orgId,
        role,
        id,
        {
          offset: typeof args.offset === 'number' ? args.offset : undefined,
          maxChars: typeof args.max_chars === 'number' ? args.max_chars : undefined,
        },
        requestId,
      )
      return toolSuccess(payload)
    }

    case 'create_document_folder': {
      const payload = await createDocumentFolderForMcp(
        db,
        orgId,
        role,
        auth.userId,
        {
          entityType: requireString(args, 'entity_type'),
          entityId: typeof args.entity_id === 'string' ? args.entity_id : undefined,
          name: typeof args.name === 'string' ? args.name : undefined,
          folderPath: typeof args.folder_path === 'string' ? args.folder_path : undefined,
          parentId: typeof args.parent_id === 'string' ? args.parent_id : null,
        },
        requestId,
      )
      return toolSuccess(payload)
    }

    case 'upload_document': {
      const payload = await uploadDocumentForMcp(
        db,
        orgId,
        role,
        auth.userId,
        {
          entityType: requireString(args, 'entity_type'),
          entityId: typeof args.entity_id === 'string' ? args.entity_id : undefined,
          name: requireString(args, 'name'),
          category: typeof args.category === 'string' ? args.category : undefined,
          mimeType: typeof args.mime_type === 'string' ? args.mime_type : undefined,
          notes: typeof args.notes === 'string' ? args.notes : null,
          folderId: typeof args.folder_id === 'string' ? args.folder_id : null,
          folderPath: typeof args.folder_path === 'string' ? args.folder_path : null,
          createFolders: typeof args.create_folders === 'boolean' ? args.create_folders : true,
          contentText: typeof args.content_text === 'string' ? args.content_text : undefined,
          contentBase64: typeof args.content_base64 === 'string' ? args.content_base64 : undefined,
        },
        requestId,
      )
      return toolSuccess(payload)
    }

    case 'create_document_upload_url': {
      const sizeBytes = args.size_bytes
      if (typeof sizeBytes !== 'number' || !Number.isInteger(sizeBytes)) {
        throw new ApiError(422, 'VALIDATION_ERROR', 'size_bytes must be an integer', {
          size_bytes: 'Required integer',
        })
      }
      const payload = await createDocumentUploadUrlForMcp(
        db,
        orgId,
        role,
        auth.userId,
        {
          entityType: requireString(args, 'entity_type'),
          entityId: typeof args.entity_id === 'string' ? args.entity_id : undefined,
          name: requireString(args, 'name'),
          category: typeof args.category === 'string' ? args.category : undefined,
          mimeType: typeof args.mime_type === 'string' ? args.mime_type : undefined,
          sizeBytes,
          sha256: requireString(args, 'sha256'),
          notes: typeof args.notes === 'string' ? args.notes : null,
          folderId: typeof args.folder_id === 'string' ? args.folder_id : null,
          folderPath: typeof args.folder_path === 'string' ? args.folder_path : null,
          createFolders: typeof args.create_folders === 'boolean' ? args.create_folders : true,
        },
        requestId,
      )
      return toolSuccess(payload)
    }

    case 'finalize_document_upload': {
      const payload = await finalizeDocumentUploadForMcp(
        db,
        orgId,
        role,
        auth.userId,
        {
          documentId: requireString(args, 'document_id'),
          expectedSizeBytes: typeof args.expected_size_bytes === 'number'
            ? args.expected_size_bytes
            : null,
          expectedSha256: typeof args.expected_sha256 === 'string' ? args.expected_sha256 : null,
        },
        requestId,
      )
      return toolSuccess(payload)
    }

    case 'move_document': {
      const payload = await moveDocumentForMcp(
        db,
        orgId,
        role,
        auth.userId,
        {
          documentId: requireString(args, 'id'),
          version: requireVersion(args),
          entityType: requireString(args, 'entity_type'),
          entityId: typeof args.entity_id === 'string' ? args.entity_id : undefined,
          folderId: typeof args.folder_id === 'string' ? args.folder_id : null,
          folderPath: typeof args.folder_path === 'string' ? args.folder_path : null,
          createFolders: typeof args.create_folders === 'boolean' ? args.create_folders : true,
        },
        requestId,
      )
      return toolSuccess(payload)
    }

    case 'list_playbooks': {
      const path = `/api/v1/playbooks${optionalQuery(args, ['limit', 'is_active'])}`
      const response = await handlePlaybooks(
        syntheticRequest('GET', path),
        db,
        '/api/v1/playbooks',
        orgId,
        role,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'get_playbook': {
      const id = parseUuid(requireString(args, 'id'), 'id')
      const path = `/api/v1/playbooks/${id}`
      const response = await handlePlaybooks(
        syntheticRequest('GET', path),
        db,
        path,
        orgId,
        role,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'list_notifications': {
      if (auth.actorType === 'api_key') {
        throw new ApiError(403, 'FORBIDDEN', 'API keys cannot read user notifications')
      }
      const path = `/api/v1/me/notifications${optionalQuery(args, ['limit'])}`
      const response = await handleNotifications(
        syntheticRequest('GET', path),
        db,
        '/api/v1/me/notifications',
        orgId,
        role,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'list_assistant_jobs': {
      if (auth.actorType === 'api_key') {
        throw new ApiError(403, 'FORBIDDEN', 'API keys cannot access scheduled assistant jobs')
      }
      const path = `/api/v1/assistant/jobs${optionalQuery(args, ['status', 'limit'])}`
      const response = await handleAssistantJobs(
        syntheticRequest('GET', path),
        db,
        '/api/v1/assistant/jobs',
        orgId,
        role,
        membership.id,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'get_assistant_job': {
      if (auth.actorType === 'api_key') {
        throw new ApiError(403, 'FORBIDDEN', 'API keys cannot access scheduled assistant jobs')
      }
      const id = parseUuid(requireString(args, 'id'), 'id')
      const path = `/api/v1/assistant/jobs/${id}`
      const response = await handleAssistantJobs(
        syntheticRequest('GET', path),
        db,
        path,
        orgId,
        role,
        membership.id,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'create_assistant_job': {
      if (auth.actorType === 'api_key') {
        throw new ApiError(403, 'FORBIDDEN', 'API keys cannot schedule assistant jobs')
      }
      const response = await handleAssistantJobs(
        syntheticRequest('POST', '/api/v1/assistant/jobs', args),
        db,
        '/api/v1/assistant/jobs',
        orgId,
        role,
        membership.id,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'update_assistant_job': {
      if (auth.actorType === 'api_key') {
        throw new ApiError(403, 'FORBIDDEN', 'API keys cannot modify scheduled assistant jobs')
      }
      const id = parseUuid(requireString(args, 'id'), 'id')
      const version = requireVersion(args)
      const { id: _id, version: _version, ...patch } = args
      const path = `/api/v1/assistant/jobs/${id}`
      const response = await handleAssistantJobs(
        syntheticRequest('PATCH', path, patch, { 'if-match': `"${version}"` }),
        db,
        path,
        orgId,
        role,
        membership.id,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    case 'delete_assistant_job': {
      if (auth.actorType === 'api_key') {
        throw new ApiError(403, 'FORBIDDEN', 'API keys cannot delete scheduled assistant jobs')
      }
      const id = parseUuid(requireString(args, 'id'), 'id')
      const version = requireVersion(args)
      const path = `/api/v1/assistant/jobs/${id}`
      const response = await handleAssistantJobs(
        syntheticRequest('DELETE', path, undefined, { 'if-match': `"${version}"` }),
        db,
        path,
        orgId,
        role,
        membership.id,
        requestId,
      )
      return await toolResultFromHttp(response)
    }

    default:
      return null
  }
}
