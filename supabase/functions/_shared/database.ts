// Bootstrap subset matching the committed migrations. Replace this with CLI-generated database
// types after a Docker/hosted reset, then keep generation in CI to prevent schema drift.
export type Json =
  | boolean
  | number
  | string
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type ProfileRow = {
  id: string
  display_name: string
  avatar_path: string | null
  locale: string
  timezone: string
  theme_preference: 'system' | 'light' | 'dark' | null
  created_at: string
  updated_at: string
}

export type OrganisationRow = {
  id: string
  name: string
  legal_name: string | null
  slug: string
  logo_path: string | null
  billing_email: string | null
  phone: string | null
  website_url: string | null
  tax_identifier: string | null
  registration_number: string | null
  address_line1: string | null
  address_line2: string | null
  city: string | null
  region: string | null
  postal_code: string | null
  default_currency: string
  timezone: string
  locale: string
  country_code: string
  theme_default: 'system' | 'light' | 'dark'
  business_summary: string | null
  settings: Json
  version: number
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export type TaxRateRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  name: string
  rate_percent: number
  is_default: boolean
  active: boolean
}

export type EmailTemplateRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  name: string
  subject: string
  body_text: string | null
  body_html: string | null
  category: 'transactional' | 'campaign' | 'chase' | 'onboarding' | 'other'
  status: 'draft' | 'active' | 'archived'
  merge_schema: Json
}

export type EmailTemplateInsert = {
  org_id: string
  name: string
  subject: string
  body_text?: string | null
  body_html?: string | null
  category: EmailTemplateRow['category']
  status?: EmailTemplateRow['status']
  merge_schema?: Json
  deleted_at?: string | null
}

export type TagRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  name: string
  color: string | null
}

export type TagInsert = {
  org_id: string
  name: string
  color?: string | null
  deleted_at?: string | null
}

export type TagAssignmentRow = {
  id: string
  org_id: string
  created_at: string
  created_by: string | null
  tag_id: string
  entity_type: 'lead' | 'contact' | 'client'
  entity_id: string
}

export type CampaignStatus =
  | 'draft'
  | 'scheduled'
  | 'sending'
  | 'completed'
  | 'cancelled'
  | 'failed'

export type CampaignRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  name: string
  status: CampaignStatus
  template_id: string | null
  mailbox_id: string | null
  scheduled_at: string | null
  started_at: string | null
  completed_at: string | null
  last_error: string | null
  last_worker_at?: string | null
  next_attempt_at?: string | null
}

export type CampaignInsert = {
  org_id: string
  name: string
  status?: CampaignStatus
  template_id?: string | null
  mailbox_id?: string | null
  scheduled_at?: string | null
  started_at?: string | null
  completed_at?: string | null
  last_error?: string | null
  last_worker_at?: string | null
  next_attempt_at?: string | null
  deleted_at?: string | null
}

export type CampaignRecipientRow = {
  id: string
  org_id: string
  campaign_id: string
  created_at: string
  updated_at: string
  entity_type: 'lead' | 'contact' | 'client'
  entity_id: string
  to_email: string
  to_name: string | null
  status: 'pending' | 'sent' | 'skipped' | 'failed'
  error: string | null
  sent_at: string | null
  email_message_id: string | null
  claimed_at?: string | null
}

export type PlaybookRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  name: string
  description: string | null
  graph_json: Json
  is_active: boolean
}

export type PlaybookInsert = {
  org_id: string
  name: string
  description?: string | null
  graph_json: Json
  is_active?: boolean
  deleted_at?: string | null
}

export type PlaybookRunRow = {
  id: string
  org_id: string
  playbook_id: string
  created_at: string
  updated_at: string
  status:
    | 'scheduled'
    | 'running'
    | 'waiting'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'skipped_busy'
  trigger_kind: string
  trigger_payload: Json
  root_entity_type: string | null
  root_entity_id: string | null
  context: Json
  current_node_id: string | null
  next_action_at: string | null
  playbook_version: number
  graph_snapshot: Json
  last_error: string | null
}

export type MembershipRow = {
  id: string
  org_id: string
  user_id: string
  role: 'owner' | 'admin' | 'member' | 'billing' | 'readonly'
  status: 'active' | 'suspended'
  job_title: string | null
  joined_at: string
  suspended_at: string | null
  created_at: string
  updated_at: string
}

export type OrganisationInvitationRow = {
  id: string
  org_id: string
  email: string
  role: Exclude<MembershipRow['role'], 'owner'>
  token_hash: string
  invited_by: string
  expires_at: string
  accepted_at: string | null
  accepted_by: string | null
  revoked_at: string | null
  revoked_by: string | null
  created_at: string
  updated_at: string
}

/** Minimal Wave B email message row for Draft response reads (RLS owner/share). */
export type EmailMessageRow = {
  id: string
  org_id: string
  subject: string | null
  from_address: string | null
  body_text: string | null
  body_html: string | null
  preview_text: string | null
  cc_addresses?: unknown
  imap_uid: number | null
  deleted_at: string | null
}

export type ContactRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  first_name: string | null
  last_name: string | null
  display_name: string
  primary_email: string | null
  primary_phone: string | null
  job_title: string | null
  company_name: string | null
  owner_membership_id: string | null
  lifecycle_status: 'active' | 'inactive' | 'archived'
  source: string | null
  notes: string | null
  last_contacted_at: string | null
  metadata: Json
}

export type LeadRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  name: string
  company_name: string | null
  primary_email: string | null
  contact_id: string | null
  client_id: string | null
  stage: 'new' | 'qualified' | 'proposal' | 'won' | 'lost'
  value_cents: number | null
  currency: string
  probability_percent: number | null
  source: string | null
  owner_membership_id: string | null
  expected_close_on: string | null
  lost_reason: string | null
  won_at: string | null
  lost_at: string | null
  converted_at: string | null
  position: number
  notes: string | null
  metadata: Json
}

export type ClientRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  name: string
  status: 'prospect' | 'active' | 'on_hold' | 'inactive' | 'archived'
  website_url: string | null
  industry: string | null
  primary_email: string | null
  invoicing_email: string | null
  phone: string | null
  tax_identifier: string | null
  tax_exempt: boolean
  email_domain: string | null
  registration_number: string | null
  default_currency: string | null
  payment_terms_days: number | null
  owner_membership_id: string | null
  converted_from_lead_id: string | null
  renewal_on: string | null
  notes: string | null
  metadata: Json
}

export type ClientContactRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  client_id: string
  contact_id: string
  role: 'primary' | 'billing' | 'decision_maker' | 'other'
  is_primary: boolean
}

export type TimelineEventRow = {
  id: string
  org_id: string
  entity_type: 'contact' | 'lead' | 'client' | 'quote' | 'invoice' | 'bill'
  entity_id: string
  kind:
    | 'note'
    | 'email'
    | 'call'
    | 'payment'
    | 'document'
    | 'status'
    | 'meeting'
    | 'task'
    | 'conversion'
  title: string
  body: string | null
  actor_type: 'user' | 'agent' | 'system' | 'integration' | 'api_key'
  actor_id: string | null
  source_type: string | null
  source_id: string | null
  payload: Json
  occurred_at: string
  created_at: string
  updated_at: string | null
  updated_by_type: 'user' | 'agent' | 'system' | 'api_key' | null
  updated_by_id: string | null
  version: number
}

export type AuditEventRow = {
  id: string
  org_id: string | null
  actor_type: 'user' | 'agent' | 'api_key' | 'system'
  actor_id: string | null
  action: string
  resource_type: string
  resource_id: string | null
  request_id: string | null
  ip_address: string | null
  user_agent: string | null
  before_data: Json | null
  after_data: Json | null
  metadata: Json
  created_at: string
}

export type ApiKeyRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  name: string
  prefix: string
  key_hash: string
  role: MembershipRow['role']
  scopes: string[]
  expires_at: string | null
  last_used_at: string | null
  revoked_at: string | null
}

export type ApiKeyInsert =
  & Pick<ApiKeyRow, 'org_id' | 'name' | 'prefix' | 'key_hash' | 'role'>
  & Partial<
    Omit<ApiKeyRow, 'id' | 'org_id' | 'name' | 'prefix' | 'key_hash' | 'role'>
  >

export type UserNotificationRow = {
  id: string
  org_id: string
  recipient_membership_id: string
  kind: 'email.received' | 'timeline.mention'
  title: string
  body: string | null
  source_type: 'email_message' | 'timeline_event'
  source_id: string
  payload: Json
  read_at: string | null
  created_at: string
}

export type ProductCategoryRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  name: string
  description: string | null
  position: number
}

export type ProductRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  sku: string
  name: string
  description: string | null
  category_id: string | null
  product_type: 'product' | 'service'
  unit_name: string | null
  unit_price_cents: number
  cost_price_cents: number | null
  currency: string
  tax_rate_id: string | null
  track_stock: boolean
  stock_qty: number | null
  low_stock_at: number | null
  status: 'active' | 'archived'
  metadata: Json
}

export type InventoryMovementRow = {
  id: string
  org_id: string
  created_at: string
  created_by: string | null
  product_id: string
  quantity_delta: number
  reason: 'opening' | 'adjustment' | 'invoice' | 'return' | 'void'
  reference_type: string | null
  reference_id: string | null
  occurred_at: string
  note: string | null
}

export type ApiIdempotencyKeyRow = {
  id: string
  org_id: string
  actor_type: 'user' | 'agent' | 'api_key'
  actor_id: string
  idempotency_key_hash: string
  route: string
  request_hash: string
  response_status: number | null
  response_body: Json | null
  resource_type: string | null
  resource_id: string | null
  created_at: string
  expires_at: string
}

export type QuoteRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  number: string
  title: string
  client_id: string | null
  lead_id: string | null
  contact_id: string | null
  owner_membership_id: string | null
  status: 'draft' | 'sent' | 'accepted' | 'rejected' | 'expired' | 'void'
  currency: string
  issue_on: string
  valid_until: string | null
  subtotal_cents: number
  discount_cents: number
  tax_cents: number
  total_cents: number
  party_snapshot: Json
  terms: string | null
  notes: string | null
  internal_notes: string | null
  sent_at: string | null
  viewed_at: string | null
  accepted_at: string | null
  rejected_at: string | null
  converted_invoice_id: string | null
}

export type InvoiceRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  number: string
  client_id: string
  contact_id: string | null
  quote_id: string | null
  owner_membership_id: string | null
  source: 'manual' | 'quote' | 'recurring'
  recurring_run_id: string | null
  billing_period_start: string | null
  billing_period_end: string | null
  status: 'draft' | 'sent' | 'partial' | 'paid' | 'void'
  currency: string
  issue_on: string
  due_on: string
  purchase_order_number: string | null
  subtotal_cents: number
  discount_cents: number
  tax_cents: number
  total_cents: number
  paid_cents: number
  balance_due_cents: number
  party_snapshot: Json
  payment_terms: string | null
  notes: string | null
  internal_notes: string | null
  sent_at: string | null
  viewed_at: string | null
  paid_at: string | null
  voided_at: string | null
  void_reason: string | null
}

export type RecurringInvoiceScheduleRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  name: string
  client_id: string
  contact_id: string | null
  owner_membership_id: string | null
  status: 'draft' | 'active' | 'paused' | 'completed' | 'cancelled'
  currency: string
  frequency: 'daily' | 'weekly' | 'monthly' | 'yearly'
  interval_count: number
  anchor_on: string
  rule_version: number
  weekdays: number[] | null
  day_of_month: number | null
  month_of_year: number | null
  month_end_policy: 'clamp' | 'last_day' | 'skip'
  timezone: string
  local_run_time: string
  start_on: string
  end_on: string | null
  max_occurrences: number | null
  scheduled_occurrence_count: number
  next_run_at: string | null
  last_run_at: string | null
  due_days: number
  delivery_mode: 'draft' | 'auto_send'
  pricing_mode: 'fixed' | 'catalog_at_generation'
  catch_up_policy: 'skip' | 'latest' | 'all'
  max_catch_up_runs: number
  purchase_order_number: string | null
  payment_terms: string | null
  notes: string | null
  internal_notes: string | null
  activated_at: string | null
  paused_at: string | null
  completed_at: string | null
  cancelled_at: string | null
  cancelled_by: string | null
}

export type RecurringInvoiceLineRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  schedule_id: string
  product_id: string | null
  sku_snapshot: string | null
  description_template: string
  quantity: number
  unit_price_cents: number
  discount_percent: number
  tax_rate_percent: number
  position: number
  active: boolean
}

export type RecurringInvoiceRunRow = {
  id: string
  org_id: string
  schedule_id: string
  occurrence_sequence: number | null
  occurrence_key: string
  scheduled_for: string
  occurrence_local_date: string
  occurrence_timezone: string
  schedule_version: number
  configuration_snapshot: Json
  period_start: string
  period_end: string
  trigger: 'scheduled' | 'manual' | 'catch_up'
  status:
    | 'pending'
    | 'processing'
    | 'generated'
    | 'delivery_pending'
    | 'sent'
    | 'skipped'
    | 'generation_failed'
    | 'delivery_failed'
    | 'delivery_unknown'
  attempt_count: number
  available_at: string
  claimed_at: string | null
  claimed_by: string | null
  lease_expires_at: string | null
  generated_at: string | null
  sent_at: string | null
  error_code: string | null
  error_message: string | null
  request_id: string | null
  created_at: string
  updated_at: string
}

export type RecurringInvoiceScheduleInsert =
  & Partial<RecurringInvoiceScheduleRow>
  & {
    org_id: string
    name: string
    client_id: string
    currency: string
    frequency: RecurringInvoiceScheduleRow['frequency']
    anchor_on: string
    start_on: string
  }

export type RecurringInvoiceLineInsert = Partial<RecurringInvoiceLineRow> & {
  org_id: string
  schedule_id: string
  description_template: string
  quantity: number
  unit_price_cents: number
  position: number
}

export type VendorRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  name: string
  status: 'active' | 'inactive' | 'archived'
  primary_email: string | null
  phone: string | null
  website_url: string | null
  tax_identifier: string | null
  default_currency: string | null
  payment_terms_days: number | null
  notes: string | null
  metadata: Json
}

export type BillRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  vendor_id: string
  number: string
  internal_reference: string | null
  status: 'draft' | 'received' | 'scheduled' | 'partial' | 'paid' | 'void'
  currency: string
  issue_on: string | null
  received_on: string | null
  due_on: string
  scheduled_payment_on: string | null
  subtotal_cents: number
  discount_cents: number
  tax_cents: number
  total_cents: number
  paid_cents: number
  balance_due_cents: number
  party_snapshot: Json
  notes: string | null
  attachment_document_id: string | null
  paid_at: string | null
  voided_at: string | null
  void_reason: string | null
}

export type BillLineRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  version: number
  bill_id: string
  product_id: string | null
  sku_snapshot: string | null
  description: string
  quantity: number
  unit_price_cents: number
  discount_percent: number
  tax_rate_percent: number
  subtotal_cents: number
  tax_cents: number
  total_cents: number
  position: number
}

export type PaymentRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  version: number
  direction: 'inbound' | 'outbound'
  client_id: string | null
  vendor_id: string | null
  amount_cents: number
  currency: string
  method: 'bank' | 'card' | 'cash' | 'stripe' | 'other'
  status:
    | 'pending'
    | 'completed'
    | 'unallocated'
    | 'part_allocated'
    | 'allocated'
    | 'refunded'
    | 'reversed'
    | 'failed'
  occurred_on: string
  reference: string | null
  provider: string
  provider_payment_id: string | null
  notes: string | null
  reverses_payment_id: string | null
  completed_at: string | null
  metadata: Json
}

export type PaymentInsert = {
  org_id: string
  direction: PaymentRow['direction']
  client_id?: string | null
  vendor_id?: string | null
  amount_cents: number
  currency: string
  method: PaymentRow['method']
  status?: PaymentRow['status']
  occurred_on?: string
  reference?: string | null
  provider?: string
  provider_payment_id?: string | null
  notes?: string | null
  reverses_payment_id?: string | null
  completed_at?: string | null
  metadata?: Json
}

export type PaymentAllocationRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  version: number
  payment_id: string
  invoice_id: string | null
  bill_id: string | null
  amount_cents: number
  allocated_at: string
  reversed_at: string | null
  reversal_reason: string | null
}

export type PaymentAllocationInsert = {
  org_id: string
  payment_id: string
  invoice_id?: string | null
  bill_id?: string | null
  amount_cents: number
  allocated_at?: string
  reversed_at?: string | null
  reversal_reason?: string | null
}

export type TaskRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  title: string
  description: string | null
  priority: 'p1' | 'p2' | 'p3' | 'p4'
  status: 'open' | 'in_progress' | 'blocked' | 'done' | 'cancelled'
  assignee_membership_id: string | null
  assignee_agent_id: string | null
  due_at: string | null
  started_at: string | null
  completed_at: string | null
  blocked_reason: string | null
  source: 'manual' | 'meeting' | 'email' | 'workflow' | 'agent'
  entity_type: 'contact' | 'lead' | 'client' | 'project' | null
  entity_id: string | null
  meeting_id: string | null
  project_card_id: string | null
  position: number
  metadata: Json
}

export type NoteColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple' | 'gray'

export type NoteRow = {
  id: string
  org_id: string
  owner_membership_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  title: string
  body: Json
  body_text: string
  color: NoteColor
  pinned: boolean
  search: unknown
}

export type AssistantThreadRow = {
  id: string
  org_id: string
  owner_membership_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  title: string
  last_message_at: string
}

export type AssistantMessageRow = {
  id: string
  org_id: string
  thread_id: string
  owner_membership_id: string
  message_key: string
  role: 'user' | 'assistant' | 'system'
  parts: Json
  position: number
  created_at: string
  updated_at: string
}

export type AssistantScheduledJobRow = {
  id: string
  org_id: string
  owner_membership_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  name: string
  prompt: string
  schedule_type: 'once' | 'recurring'
  status: 'active' | 'paused' | 'completed' | 'cancelled'
  run_at: string | null
  frequency: 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly' | null
  interval_count: number
  weekdays: number[] | null
  day_of_month: number | null
  month_of_year: number | null
  month_end_policy: 'clamp' | 'last_day' | 'skip'
  local_run_time: string
  timezone: string
  start_on: string | null
  anchor_on: string | null
  end_on: string | null
  max_occurrences: number | null
  delivery_channel: 'auto' | 'in_app' | 'email' | 'both'
  thread_mode: 'reuse_thread' | 'new_thread'
  assistant_thread_id: string | null
  next_run_at: string | null
  last_run_at: string | null
  last_run_status: 'running' | 'completed' | 'failed' | 'skipped' | null
  last_error_message: string | null
  run_count: number
  consecutive_failures: number
  paused_at: string | null
  completed_at: string | null
  cancelled_at: string | null
  lease_holder: string | null
  lease_expires_at: string | null
}

export type AssistantJobRunRow = {
  id: string
  org_id: string
  job_id: string
  owner_membership_id: string
  occurrence_key: string
  trigger: 'scheduled' | 'manual'
  scheduled_for: string | null
  started_at: string
  completed_at: string | null
  status: 'running' | 'completed' | 'failed' | 'skipped'
  summary_preview: string | null
  assistant_thread_id: string | null
  assistant_message_id: string | null
  tool_calls_used: string[]
  blocked_tools: string[]
  in_app_notified: boolean
  email_sent: boolean
  email_run_id: string | null
  delivery_warning: string | null
  error_code: string | null
  error_message: string | null
  claimed_by: string | null
  created_at: string
  updated_at: string
}

export type MeetingRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  title: string
  status: 'scheduled' | 'in_progress' | 'completed' | 'cancelled'
  starts_at: string
  ends_at: string
  timezone: string
  location: string | null
  meeting_url: string | null
  organiser_membership_id: string | null
  related_entity_type: 'client' | 'contact' | 'lead' | 'project' | null
  related_entity_id: string | null
  calendar_provider: string | null
  external_event_id: string | null
  transcript_status: 'none' | 'uploaded' | 'processing' | 'ready' | 'failed'
  summary_status: 'none' | 'generating' | 'ready' | 'failed'
  summary: string | null
  metadata: Json
}

export type MeetingAttendeeRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  meeting_id: string
  contact_id: string | null
  membership_id: string | null
  name: string | null
  email: string
  response_status:
    | 'needs_action'
    | 'accepted'
    | 'declined'
    | 'tentative'
    | null
  attended: boolean | null
  organiser: boolean
}

export type MeetingTranscriptRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  meeting_id: string
  document_id: string | null
  provider: string | null
  language_code: string | null
  status: 'uploaded' | 'processing' | 'ready' | 'failed'
  plain_text: string | null
  segments: Json | null
  processed_at: string | null
  error_code: string | null
}

export type MeetingTaskProposalRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  meeting_id: string
  title: string
  description: string | null
  suggested_assignee_membership_id: string | null
  suggested_due_at: string | null
  confidence: number | null
  status: 'proposed' | 'accepted' | 'dismissed'
  accepted_task_id: string | null
  decided_by: string | null
  decided_at: string | null
}

export type ProjectRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  client_id: string | null
  name: string
  description: string | null
  status: 'planning' | 'active' | 'blocked' | 'done' | 'archived'
  owner_membership_id: string | null
  starts_on: string | null
  due_on: string | null
  completed_at: string | null
  position: number
}

export type ProjectColumnRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  project_id: string
  name: string
  key: string
  position: number
  wip_limit: number | null
}

export type ProjectCardRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  project_id: string
  column_id: string
  title: string
  description: string | null
  assignee_membership_id: string | null
  task_id: string | null
  due_at: string | null
  position: number
  completed_at: string | null
}

export type InvoiceLineRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  version: number
  invoice_id: string
  product_id: string | null
  sku_snapshot: string | null
  description: string
  quantity: number
  unit_price_cents: number
  discount_percent: number
  tax_rate_percent: number
  subtotal_cents: number
  tax_cents: number
  total_cents: number
  position: number
}

export type DocumentRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  name: string
  category: string
  notes: string | null
  bucket: string
  storage_path: string
  storage_version: string | null
  mime_type: string
  size_bytes: number
  sha256: string
  uploaded_by: string | null
  uploaded_at: string | null
  scan_status: 'pending' | 'clean' | 'infected' | 'failed'
  metadata: Json
  status: 'pending_upload' | 'ready' | 'orphan' | 'failed'
  upload_expires_at: string | null
}

export type DocumentFolderRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  entity_type: string
  entity_id: string
  parent_id: string | null
  name: string
}

export type MailboxAccountRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  membership_id: string
  email_address: string
  from_name: string | null
  imap_host: string
  imap_port: number
  imap_security: 'tls' | 'starttls' | 'none'
  smtp_host: string
  smtp_port: number
  smtp_security: 'tls' | 'starttls' | 'none'
  username: string
  status: 'pending' | 'active' | 'error' | 'disabled'
  last_checked_at: string | null
  last_error_code: string | null
  credentials_updated_at: string | null
  sync_lookback_days: number
  sync_max_messages: number
  sync_max_body_bytes: number
  sync_attachments_metadata_only: boolean
  sync_lease_until: string | null
  sync_lease_holder: string | null
  consecutive_auth_failures: number
  auth_mode: 'password' | 'oauth'
  oauth_provider: 'microsoft' | 'google' | null
  imap_uidvalidity: number | null
  sync_high_uid: number | null
  sync_low_uid: number | null
  sync_catchup_complete: boolean
  sync_interval_minutes: number
}

export type OrgInvoiceEmailAccountRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  from_address: string
  from_name: string | null
  reply_to: string | null
  smtp_host: string
  smtp_port: number
  smtp_security: 'tls' | 'starttls' | 'none'
  username: string
  secret_ref: string | null
  status: 'pending' | 'active' | 'error' | 'disabled'
  subject_template: string
  body_template: string
  copy_enabled: boolean
  copy_recipients: string[]
  copy_subject_template: string
  copy_body_template: string
  last_tested_at: string | null
  last_error_code: string | null
  last_error_message: string | null
  credentials_updated_at: string | null
}

/** Public SELECT shape — secret_ref intentionally omitted. */
export type CalendarConnectionRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  membership_id: string
  provider: 'google' | 'microsoft' | 'caldav'
  external_account_id: string | null
  calendar_id: string
  account_email: string | null
  caldav_url: string | null
  status: 'pending' | 'active' | 'error' | 'disabled'
  last_sync_at: string | null
  last_error_code: string | null
  credentials_updated_at: string | null
}

export type IntegrationRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  type: 'ai_openai' | 'ai_anthropic' | 'ai_google' | 'ai_openrouter'
  name: string
  status: 'pending' | 'active' | 'error' | 'disabled'
  config: Json
  external_account_id: string | null
  connected_by: string | null
  last_sync_at: string | null
  last_error_code: string | null
  credentials_updated_at: string | null
}

export type EmailSendQuotaUsageRow = {
  org_id: string
  mailbox_account_id: string
  usage_date: string
  sent_count: number
}

export type OrgAgentEmailAccountRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  email_address: string
  display_name: string | null
  reply_to: string | null
  smtp_host: string
  smtp_port: number
  smtp_security: 'tls' | 'starttls' | 'none'
  smtp_username: string
  inbound_enabled: boolean
  imap_host: string | null
  imap_port: number | null
  imap_security: 'tls' | 'starttls' | 'none'
  imap_username: string | null
  sync_interval_minutes: number
  inbound_instructions: string | null
  status: 'active' | 'error' | 'disabled'
  last_tested_at: string | null
  last_synced_at: string | null
  last_error_code: string | null
  last_error_message: string | null
  sync_uidvalidity: number | null
  sync_high_uid: number | null
  sync_catchup_complete: boolean
}

export type OrgAgentEmailRunRow = {
  id: string
  org_id: string
  account_id: string
  created_at: string
  completed_at: string | null
  direction: 'inbound' | 'outbound'
  provider_message_id: string | null
  in_reply_to_message_id: string | null
  outbound_message_id: string | null
  sender_email: string | null
  recipient_emails: string[]
  matched_membership_id: string | null
  matched_role: string | null
  assistant_thread_id: string | null
  subject: string | null
  body_preview: string | null
  review_version: number | null
  inbox_body: string | null
  inbox_truncated: boolean
  reply_text: string | null
  reviewed_by: string | null
  reviewer_name: string | null
  reviewed_at: string | null
  status:
    | 'processing'
    | 'replied'
    | 'sent'
    | 'ignored'
    | 'failed'
    | 'pending_review'
    | 'denied'
    | 'sending'
    | 'delivery_unknown'
  ignore_reason: string | null
  error_message: string | null
  tool_calls_used: string[]
  blocked_tools: string[]
}

export type DocumentLinkRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  deleted_at: string | null
  version: number
  document_id: string
  entity_type: string
  entity_id: string
  folder_id: string | null
}

export type QuoteLineRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  version: number
  quote_id: string
  product_id: string | null
  sku_snapshot: string | null
  description: string
  quantity: number
  unit_price_cents: number
  discount_percent: number
  tax_rate_percent: number
  subtotal_cents: number
  tax_cents: number
  total_cents: number
  position: number
}

export type QuoteRecipientRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  version: number
  quote_id: string
  contact_id: string
  position: number
  is_billing: boolean
}

export type InvoiceRecipientRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  version: number
  invoice_id: string
  contact_id: string
  position: number
  is_billing: boolean
}

export type RecurringInvoiceScheduleRecipientRow = {
  id: string
  org_id: string
  created_at: string
  updated_at: string
  created_by: string | null
  updated_by: string | null
  version: number
  schedule_id: string
  contact_id: string
  position: number
  is_billing: boolean
}

type ProfileInsert =
  & Pick<ProfileRow, 'display_name' | 'id'>
  & Partial<Omit<ProfileRow, 'id'>>
type TaxRateInsert =
  & Pick<TaxRateRow, 'name' | 'org_id' | 'rate_percent'>
  & Partial<Omit<TaxRateRow, 'id' | 'name' | 'org_id' | 'rate_percent'>>
type OrganisationInsert =
  & Pick<OrganisationRow, 'country_code' | 'name' | 'slug'>
  & Partial<Omit<OrganisationRow, 'country_code' | 'id' | 'name' | 'slug'>>
type MembershipInsert =
  & Pick<MembershipRow, 'org_id' | 'role' | 'user_id'>
  & Partial<Omit<MembershipRow, 'id' | 'org_id' | 'role' | 'user_id'>>
type OrganisationInvitationInsert =
  & Pick<
    OrganisationInvitationRow,
    'org_id' | 'email' | 'role' | 'token_hash' | 'invited_by' | 'expires_at'
  >
  & Partial<
    Omit<
      OrganisationInvitationRow,
      | 'id'
      | 'org_id'
      | 'email'
      | 'role'
      | 'token_hash'
      | 'invited_by'
      | 'expires_at'
    >
  >
type ContactInsert =
  & Pick<ContactRow, 'display_name' | 'org_id'>
  & Partial<Omit<ContactRow, 'display_name' | 'id' | 'org_id'>>
type LeadInsert =
  & Pick<LeadRow, 'name' | 'org_id'>
  & Partial<Omit<LeadRow, 'id' | 'name' | 'org_id'>>
type ClientInsert =
  & Pick<ClientRow, 'name' | 'org_id'>
  & Partial<Omit<ClientRow, 'id' | 'name' | 'org_id'>>
type ClientContactInsert =
  & Pick<ClientContactRow, 'client_id' | 'contact_id' | 'org_id'>
  & Partial<
    Omit<ClientContactRow, 'client_id' | 'contact_id' | 'id' | 'org_id'>
  >
type TimelineEventInsert =
  & Pick<
    TimelineEventRow,
    'actor_type' | 'entity_id' | 'entity_type' | 'kind' | 'org_id' | 'title'
  >
  & Partial<
    Omit<
      TimelineEventRow,
      | 'actor_type'
      | 'entity_id'
      | 'entity_type'
      | 'id'
      | 'kind'
      | 'org_id'
      | 'title'
    >
  >
type ProductCategoryInsert =
  & Pick<ProductCategoryRow, 'name' | 'org_id'>
  & Partial<Omit<ProductCategoryRow, 'id' | 'name' | 'org_id'>>
type ProductInsert =
  & Pick<ProductRow, 'name' | 'org_id' | 'sku' | 'unit_price_cents'>
  & Partial<
    Omit<ProductRow, 'id' | 'name' | 'org_id' | 'sku' | 'unit_price_cents'>
  >
type InventoryMovementInsert =
  & Pick<
    InventoryMovementRow,
    'org_id' | 'product_id' | 'quantity_delta' | 'reason'
  >
  & Partial<
    Omit<
      InventoryMovementRow,
      'id' | 'org_id' | 'product_id' | 'quantity_delta' | 'reason'
    >
  >
type ApiIdempotencyKeyInsert =
  & Pick<
    ApiIdempotencyKeyRow,
    | 'actor_id'
    | 'actor_type'
    | 'expires_at'
    | 'idempotency_key_hash'
    | 'org_id'
    | 'request_hash'
    | 'route'
  >
  & Partial<
    Omit<
      ApiIdempotencyKeyRow,
      | 'actor_id'
      | 'actor_type'
      | 'expires_at'
      | 'id'
      | 'idempotency_key_hash'
      | 'org_id'
      | 'request_hash'
      | 'route'
    >
  >
type QuoteInsert =
  & Pick<QuoteRow, 'number' | 'org_id' | 'title' | 'currency'>
  & Partial<Omit<QuoteRow, 'id' | 'number' | 'org_id' | 'title' | 'currency'>>
type InvoiceInsert =
  & Pick<InvoiceRow, 'client_id' | 'currency' | 'due_on' | 'number' | 'org_id'>
  & Partial<
    Omit<
      InvoiceRow,
      'client_id' | 'currency' | 'due_on' | 'id' | 'number' | 'org_id'
    >
  >
type InvoiceLineInsert =
  & Pick<
    InvoiceLineRow,
    | 'description'
    | 'invoice_id'
    | 'org_id'
    | 'position'
    | 'quantity'
    | 'subtotal_cents'
    | 'tax_cents'
    | 'total_cents'
    | 'unit_price_cents'
  >
  & Partial<
    Omit<
      InvoiceLineRow,
      | 'description'
      | 'id'
      | 'invoice_id'
      | 'org_id'
      | 'position'
      | 'quantity'
      | 'subtotal_cents'
      | 'tax_cents'
      | 'total_cents'
      | 'unit_price_cents'
    >
  >
type QuoteLineInsert =
  & Pick<
    QuoteLineRow,
    | 'description'
    | 'org_id'
    | 'position'
    | 'quantity'
    | 'quote_id'
    | 'subtotal_cents'
    | 'tax_cents'
    | 'total_cents'
    | 'unit_price_cents'
  >
  & Partial<
    Omit<
      QuoteLineRow,
      | 'description'
      | 'id'
      | 'org_id'
      | 'position'
      | 'quantity'
      | 'quote_id'
      | 'subtotal_cents'
      | 'tax_cents'
      | 'total_cents'
      | 'unit_price_cents'
    >
  >

type VendorInsert =
  & Pick<VendorRow, 'name' | 'org_id'>
  & Partial<Omit<VendorRow, 'id' | 'name' | 'org_id'>>
type BillInsert =
  & Pick<BillRow, 'currency' | 'due_on' | 'number' | 'org_id' | 'vendor_id'>
  & Partial<
    Omit<
      BillRow,
      'currency' | 'due_on' | 'id' | 'number' | 'org_id' | 'vendor_id'
    >
  >
type BillLineInsert =
  & Pick<
    BillLineRow,
    | 'bill_id'
    | 'description'
    | 'org_id'
    | 'position'
    | 'quantity'
    | 'subtotal_cents'
    | 'tax_cents'
    | 'total_cents'
    | 'unit_price_cents'
  >
  & Partial<
    Omit<
      BillLineRow,
      | 'bill_id'
      | 'description'
      | 'id'
      | 'org_id'
      | 'position'
      | 'quantity'
      | 'subtotal_cents'
      | 'tax_cents'
      | 'total_cents'
      | 'unit_price_cents'
    >
  >
type TaskInsert =
  & Pick<TaskRow, 'org_id' | 'title'>
  & Partial<Omit<TaskRow, 'id' | 'org_id' | 'title'>>
type NoteInsert =
  & Pick<NoteRow, 'org_id' | 'owner_membership_id'>
  & Partial<Omit<NoteRow, 'id' | 'org_id' | 'owner_membership_id' | 'search'>>
type MeetingInsert =
  & Pick<MeetingRow, 'org_id' | 'title' | 'starts_at' | 'ends_at' | 'timezone'>
  & Partial<
    Omit<
      MeetingRow,
      'id' | 'org_id' | 'title' | 'starts_at' | 'ends_at' | 'timezone'
    >
  >
type MeetingAttendeeInsert =
  & Pick<MeetingAttendeeRow, 'org_id' | 'meeting_id' | 'email'>
  & Partial<Omit<MeetingAttendeeRow, 'id' | 'org_id' | 'meeting_id' | 'email'>>
type MeetingTranscriptInsert =
  & Pick<MeetingTranscriptRow, 'org_id' | 'meeting_id' | 'status'>
  & Partial<
    Omit<MeetingTranscriptRow, 'id' | 'org_id' | 'meeting_id' | 'status'>
  >
type MeetingTaskProposalInsert =
  & Pick<MeetingTaskProposalRow, 'org_id' | 'meeting_id' | 'title'>
  & Partial<
    Omit<MeetingTaskProposalRow, 'id' | 'org_id' | 'meeting_id' | 'title'>
  >

export type Database = {
  public: {
    Tables: {
      profiles: {
        Row: ProfileRow
        Insert: ProfileInsert
        Update: Partial<ProfileInsert>
        Relationships: []
      }
      organisations: {
        Row: OrganisationRow
        Insert: OrganisationInsert
        Update: Partial<OrganisationInsert>
        Relationships: []
      }
      tax_rates: {
        Row: TaxRateRow
        Insert: TaxRateInsert
        Update: Partial<TaxRateInsert>
        Relationships: []
      }
      email_templates: {
        Row: EmailTemplateRow
        Insert: EmailTemplateInsert
        Update: Partial<EmailTemplateInsert>
        Relationships: []
      }
      tags: {
        Row: TagRow
        Insert: TagInsert
        Update: Partial<TagInsert>
        Relationships: []
      }
      tag_assignments: {
        Row: TagAssignmentRow
        Insert: {
          org_id: string
          tag_id: string
          entity_type: TagAssignmentRow['entity_type']
          entity_id: string
        }
        Update: Record<string, never>
        Relationships: []
      }
      campaigns: {
        Row: CampaignRow
        Insert: CampaignInsert
        Update: Partial<CampaignInsert>
        Relationships: []
      }
      campaign_events: {
        Row: {
          id: string
          org_id: string
          campaign_id: string
          created_at: string
          level: 'info' | 'warning' | 'error'
          message: string
        }
        Insert: {
          org_id: string
          campaign_id: string
          level: 'info' | 'warning' | 'error'
          message: string
        }
        Update: Record<string, never>
        Relationships: []
      }
      campaign_audience_tags: {
        Row: {
          campaign_id: string
          org_id: string
          tag_id: string
          created_at: string
        }
        Insert: {
          campaign_id: string
          org_id: string
          tag_id: string
        }
        Update: Record<string, never>
        Relationships: []
      }
      campaign_audience_entity_types: {
        Row: {
          campaign_id: string
          org_id: string
          entity_type: 'lead' | 'contact' | 'client'
          created_at: string
        }
        Insert: {
          campaign_id: string
          org_id: string
          entity_type: 'lead' | 'contact' | 'client'
        }
        Update: Record<string, never>
        Relationships: []
      }
      campaign_recipients: {
        Row: CampaignRecipientRow
        Insert: {
          org_id: string
          campaign_id: string
          entity_type: CampaignRecipientRow['entity_type']
          entity_id: string
          to_email: string
          to_name?: string | null
          status?: CampaignRecipientRow['status']
          error?: string | null
          sent_at?: string | null
          email_message_id?: string | null
        }
        Update: Partial<{
          status: CampaignRecipientRow['status']
          claimed_at: string | null
          error: string | null
          sent_at: string | null
          email_message_id: string | null
          updated_at: string
        }>
        Relationships: []
      }
      playbooks: {
        Row: PlaybookRow
        Insert: PlaybookInsert
        Update: Partial<PlaybookInsert>
        Relationships: []
      }
      playbook_runs: {
        Row: PlaybookRunRow
        Insert: Partial<PlaybookRunRow> & {
          org_id: string
          playbook_id: string
          status: PlaybookRunRow['status']
          trigger_kind: string
          playbook_version: number
          graph_snapshot: Json
        }
        Update: Partial<PlaybookRunRow>
        Relationships: []
      }
      playbook_run_steps: {
        Row: {
          id: string
          org_id: string
          run_id: string
          created_at: string
          node_id: string
          node_type: string
          status: 'started' | 'completed' | 'failed' | 'skipped'
          started_at: string
          finished_at: string | null
          result: Json
          error: string | null
        }
        Insert: {
          org_id: string
          run_id: string
          node_id: string
          node_type: string
          status: 'started' | 'completed' | 'failed' | 'skipped'
          finished_at?: string | null
          result?: Json
          error?: string | null
        }
        Update: Record<string, never>
        Relationships: []
      }
      playbook_send_ledger: {
        Row: {
          id: string
          org_id: string
          run_id: string
          node_id: string
          dedupe_key: string
          created_at: string
        }
        Insert: {
          org_id: string
          run_id: string
          node_id: string
          dedupe_key: string
        }
        Update: Record<string, never>
        Relationships: []
      }
      memberships: {
        Row: MembershipRow
        Insert: MembershipInsert
        Update: Partial<MembershipInsert>
        Relationships: []
      }
      organisation_invitations: {
        Row: OrganisationInvitationRow
        Insert: OrganisationInvitationInsert
        Update: Partial<OrganisationInvitationInsert>
        Relationships: []
      }
      contacts: {
        Row: ContactRow
        Insert: ContactInsert
        Update: Partial<ContactInsert>
        Relationships: []
      }
      leads: {
        Row: LeadRow
        Insert: LeadInsert
        Update: Partial<LeadInsert>
        Relationships: []
      }
      clients: {
        Row: ClientRow
        Insert: ClientInsert
        Update: Partial<ClientInsert>
        Relationships: []
      }
      client_contacts: {
        Row: ClientContactRow
        Insert: ClientContactInsert
        Update: Partial<ClientContactInsert>
        Relationships: []
      }
      timeline_events: {
        Row: TimelineEventRow
        Insert: TimelineEventInsert
        Update: Partial<TimelineEventInsert>
        Relationships: []
      }
      audit_events: {
        Row: AuditEventRow
        Insert:
          & Partial<AuditEventRow>
          & Pick<AuditEventRow, 'actor_type' | 'action' | 'resource_type'>
        Update: Partial<AuditEventRow>
        Relationships: []
      }
      api_keys: {
        Row: ApiKeyRow
        Insert: ApiKeyInsert
        Update: Partial<ApiKeyInsert>
        Relationships: []
      }
      user_notifications: {
        Row: UserNotificationRow
        Insert:
          & Partial<UserNotificationRow>
          & Pick<
            UserNotificationRow,
            | 'org_id'
            | 'recipient_membership_id'
            | 'kind'
            | 'title'
            | 'source_type'
            | 'source_id'
          >
        Update: Partial<UserNotificationRow>
        Relationships: []
      }
      email_messages: {
        Row: EmailMessageRow
        Insert:
          & Partial<EmailMessageRow>
          & Pick<EmailMessageRow, 'id' | 'org_id'>
        Update: Partial<EmailMessageRow>
        Relationships: []
      }
      product_categories: {
        Row: ProductCategoryRow
        Insert: ProductCategoryInsert
        Update: Partial<ProductCategoryInsert>
        Relationships: []
      }
      products: {
        Row: ProductRow
        Insert: ProductInsert
        Update: Partial<ProductInsert>
        Relationships: []
      }
      inventory_movements: {
        Row: InventoryMovementRow
        Insert: InventoryMovementInsert
        Update: Partial<InventoryMovementInsert>
        Relationships: []
      }
      api_idempotency_keys: {
        Row: ApiIdempotencyKeyRow
        Insert: ApiIdempotencyKeyInsert
        Update: Partial<ApiIdempotencyKeyInsert>
        Relationships: []
      }
      quotes: {
        Row: QuoteRow
        Insert: QuoteInsert
        Update: Partial<QuoteInsert>
        Relationships: []
      }
      quote_lines: {
        Row: QuoteLineRow
        Insert: QuoteLineInsert
        Update: Partial<QuoteLineInsert>
        Relationships: []
      }
      quote_recipients: {
        Row: QuoteRecipientRow
        Insert: Partial<QuoteRecipientRow> & {
          org_id: string
          quote_id: string
          contact_id: string
          position: number
        }
        Update: Partial<QuoteRecipientRow>
        Relationships: []
      }
      invoices: {
        Row: InvoiceRow
        Insert: InvoiceInsert
        Update: Partial<InvoiceInsert>
        Relationships: []
      }
      invoice_lines: {
        Row: InvoiceLineRow
        Insert: InvoiceLineInsert
        Update: Partial<InvoiceLineInsert>
        Relationships: []
      }
      invoice_recipients: {
        Row: InvoiceRecipientRow
        Insert: Partial<InvoiceRecipientRow> & {
          org_id: string
          invoice_id: string
          contact_id: string
          position: number
        }
        Update: Partial<InvoiceRecipientRow>
        Relationships: []
      }

      vendors: {
        Row: VendorRow
        Insert: VendorInsert
        Update: Partial<VendorInsert>
        Relationships: []
      }
      bills: {
        Row: BillRow
        Insert: BillInsert
        Update: Partial<BillInsert>
        Relationships: []
      }
      bill_lines: {
        Row: BillLineRow
        Insert: BillLineInsert
        Update: Partial<BillLineInsert>
        Relationships: []
      }
      recurring_invoice_schedules: {
        Row: RecurringInvoiceScheduleRow
        Insert: RecurringInvoiceScheduleInsert
        Update: Partial<RecurringInvoiceScheduleInsert>
        Relationships: []
      }
      recurring_invoice_lines: {
        Row: RecurringInvoiceLineRow
        Insert: RecurringInvoiceLineInsert
        Update: Partial<RecurringInvoiceLineInsert>
        Relationships: []
      }
      recurring_invoice_schedule_recipients: {
        Row: RecurringInvoiceScheduleRecipientRow
        Insert: Partial<RecurringInvoiceScheduleRecipientRow> & {
          org_id: string
          schedule_id: string
          contact_id: string
          position: number
        }
        Update: Partial<RecurringInvoiceScheduleRecipientRow>
        Relationships: []
      }
      recurring_invoice_runs: {
        Row: RecurringInvoiceRunRow
        Insert: Partial<RecurringInvoiceRunRow>
        Update: Partial<RecurringInvoiceRunRow>
        Relationships: []
      }
      payments: {
        Row: PaymentRow
        Insert: PaymentInsert
        Update: Partial<PaymentInsert>
        Relationships: []
      }
      payment_allocations: {
        Row: PaymentAllocationRow
        Insert: PaymentAllocationInsert
        Update: Partial<PaymentAllocationInsert>
        Relationships: []
      }
      tasks: {
        Row: TaskRow
        Insert: TaskInsert
        Update: Partial<TaskInsert>
        Relationships: []
      }
      notes: {
        Row: NoteRow
        Insert: NoteInsert
        Update: Partial<NoteInsert>
        Relationships: []
      }
      assistant_threads: {
        Row: AssistantThreadRow
        Insert:
          & Pick<AssistantThreadRow, 'org_id' | 'owner_membership_id'>
          & Partial<Omit<AssistantThreadRow, 'id' | 'org_id' | 'owner_membership_id'>>
        Update: Partial<Omit<AssistantThreadRow, 'id' | 'org_id' | 'owner_membership_id'>>
        Relationships: []
      }
      assistant_messages: {
        Row: AssistantMessageRow
        Insert:
          & Pick<
            AssistantMessageRow,
            'org_id' | 'thread_id' | 'owner_membership_id' | 'message_key' | 'role'
          >
          & Partial<
            Omit<
              AssistantMessageRow,
              'id' | 'org_id' | 'thread_id' | 'owner_membership_id' | 'message_key' | 'role'
            >
          >
        Update: Partial<
          Omit<AssistantMessageRow, 'id' | 'org_id' | 'thread_id' | 'owner_membership_id'>
        >
        Relationships: []
      }
      assistant_scheduled_jobs: {
        Row: AssistantScheduledJobRow
        Insert:
          & Pick<
            AssistantScheduledJobRow,
            'org_id' | 'owner_membership_id' | 'name' | 'prompt' | 'schedule_type'
          >
          & Partial<
            Omit<
              AssistantScheduledJobRow,
              'id' | 'org_id' | 'owner_membership_id' | 'name' | 'prompt' | 'schedule_type'
            >
          >
        Update: Partial<
          Omit<AssistantScheduledJobRow, 'id' | 'org_id' | 'owner_membership_id'>
        >
        Relationships: []
      }
      assistant_job_runs: {
        Row: AssistantJobRunRow
        Insert:
          & Pick<
            AssistantJobRunRow,
            'org_id' | 'job_id' | 'owner_membership_id' | 'occurrence_key'
          >
          & Partial<
            Omit<
              AssistantJobRunRow,
              'id' | 'org_id' | 'job_id' | 'owner_membership_id' | 'occurrence_key'
            >
          >
        Update: Partial<
          Omit<AssistantJobRunRow, 'id' | 'org_id' | 'job_id' | 'owner_membership_id'>
        >
        Relationships: []
      }
      meetings: {
        Row: MeetingRow
        Insert: MeetingInsert
        Update: Partial<MeetingInsert>
        Relationships: []
      }
      meeting_attendees: {
        Row: MeetingAttendeeRow
        Insert: MeetingAttendeeInsert
        Update: Partial<MeetingAttendeeInsert>
        Relationships: []
      }
      meeting_transcripts: {
        Row: MeetingTranscriptRow
        Insert: MeetingTranscriptInsert
        Update: Partial<MeetingTranscriptInsert>
        Relationships: []
      }
      meeting_task_proposals: {
        Row: MeetingTaskProposalRow
        Insert: MeetingTaskProposalInsert
        Update: Partial<MeetingTaskProposalInsert>
        Relationships: []
      }
      projects: {
        Row: ProjectRow
        Insert: Partial<ProjectRow> & Pick<ProjectRow, 'org_id' | 'name'>
        Update: Partial<ProjectRow>
        Relationships: []
      }
      project_columns: {
        Row: ProjectColumnRow
        Insert:
          & Partial<ProjectColumnRow>
          & Pick<
            ProjectColumnRow,
            'org_id' | 'project_id' | 'name' | 'key'
          >
        Update: Partial<ProjectColumnRow>
        Relationships: []
      }
      project_cards: {
        Row: ProjectCardRow
        Insert:
          & Partial<ProjectCardRow>
          & Pick<
            ProjectCardRow,
            'org_id' | 'project_id' | 'column_id' | 'title'
          >
        Update: Partial<ProjectCardRow>
        Relationships: []
      }
      documents: {
        Row: DocumentRow
        Insert: Partial<DocumentRow>
        Update: Partial<DocumentRow>
        Relationships: []
      }
      document_folders: {
        Row: DocumentFolderRow
        Insert: Partial<DocumentFolderRow>
        Update: Partial<DocumentFolderRow>
        Relationships: []
      }
      document_links: {
        Row: DocumentLinkRow
        Insert: Partial<DocumentLinkRow>
        Update: Partial<DocumentLinkRow>
        Relationships: []
      }
      mailbox_accounts: {
        Row: MailboxAccountRow
        Insert: Partial<MailboxAccountRow>
        Update: Partial<MailboxAccountRow>
        Relationships: []
      }
      org_invoice_email_accounts: {
        Row: OrgInvoiceEmailAccountRow
        Insert: Partial<OrgInvoiceEmailAccountRow>
        Update: Partial<OrgInvoiceEmailAccountRow>
        Relationships: []
      }
      calendar_connections: {
        Row: CalendarConnectionRow
        Insert: Partial<CalendarConnectionRow>
        Update: Partial<CalendarConnectionRow>
        Relationships: []
      }
      integrations: {
        Row: IntegrationRow
        Insert: Partial<IntegrationRow>
        Update: Partial<IntegrationRow>
        Relationships: []
      }
      email_send_quota_usage: {
        Row: EmailSendQuotaUsageRow
        Insert: Partial<EmailSendQuotaUsageRow>
        Update: Partial<EmailSendQuotaUsageRow>
        Relationships: []
      }
      org_agent_email_accounts: {
        Row: OrgAgentEmailAccountRow
        Insert: Partial<OrgAgentEmailAccountRow>
        Update: Partial<OrgAgentEmailAccountRow>
        Relationships: []
      }
      org_agent_email_runs: {
        Row: OrgAgentEmailRunRow
        Insert: Partial<OrgAgentEmailRunRow>
        Update: Partial<OrgAgentEmailRunRow>
        Relationships: []
      }
    }
    Views: Record<string, never>
    Functions: {
      create_organisation: {
        Args: {
          p_country_code: string
          p_default_currency?: string
          p_locale?: string
          p_name: string
          p_slug: string
          p_timezone?: string
        }
        Returns: OrganisationRow
      }
      list_organisation_invitations: {
        Args: { p_org_id: string }
        Returns: Json
      }
      create_organisation_invitation: {
        Args: {
          p_org_id: string
          p_email: string
          p_role: string
          p_token_hash: string
          p_expires_at: string
        }
        Returns: Json
      }
      revoke_organisation_invitation: {
        Args: { p_org_id: string; p_invitation_id: string }
        Returns: Json
      }
      accept_organisation_invitation: {
        Args: { p_token_hash: string }
        Returns: Json
      }
      list_organisation_members: {
        Args: { p_org_id: string }
        Returns: Json
      }
      update_organisation_member: {
        Args: {
          p_org_id: string
          p_membership_id: string
          p_role?: string | null
          p_status?: string | null
        }
        Returns: Json
      }
      remove_organisation_member: {
        Args: { p_org_id: string; p_membership_id: string }
        Returns: undefined
      }
      transfer_organisation_ownership: {
        Args: { p_org_id: string; p_target_membership_id: string }
        Returns: Json
      }
      convert_lead: {
        Args: {
          p_client_name?: string
          p_client_status?: string
          p_lead_id: string
        }
        Returns: Json
      }
      create_timeline_event: {
        Args: {
          p_actor_id?: string | null
          p_actor_type?: string | null
          p_body?: string | null
          p_entity_id: string
          p_entity_type: string
          p_kind: string
          p_org_id: string
          p_payload?: Json
          p_title: string
        }
        Returns: TimelineEventRow
      }
      update_timeline_event: {
        Args: {
          p_org_id: string
          p_event_id: string
          p_expected_version?: number | null
          p_title?: string | null
          p_body?: string | null
          p_has_body?: boolean
          p_kind?: string | null
          p_payload?: Json | null
          p_actor_type?: string | null
          p_actor_id?: string | null
        }
        Returns: TimelineEventRow
      }
      list_org_timeline_events: {
        Args: {
          p_cursor_id?: string | null
          p_cursor_occurred_at?: string | null
          p_limit?: number
          p_org_id: string
        }
        Returns: TimelineEventRow[]
      }
      append_audit_event_for_api_key: {
        Args: {
          p_action: string
          p_after_data?: Json | null
          p_api_key_id: string
          p_metadata?: Json
          p_org_id: string
          p_request_id?: string | null
          p_resource_id: string
          p_resource_type: string
        }
        Returns: string
      }
      adjust_product_stock: {
        Args: {
          p_note?: string
          p_occurred_at?: string
          p_product_id: string
          p_quantity_delta: number
          p_reason?: string
        }
        Returns: Json
      }
      adjust_product_stock_idempotent: {
        Args: {
          p_idempotency_key_hash: string
          p_note?: string
          p_occurred_at?: string
          p_org_id: string
          p_product_id: string
          p_quantity_delta: number
          p_reason?: string
          p_request_hash: string
          p_route: string
          p_ttl_seconds?: number
        }
        Returns: Json
      }
      create_quote_draft: {
        Args: {
          p_actor_id?: string | null
          p_lines?: Json
          p_org_id: string
          p_payload: Json
        }
        Returns: Json
      }
      save_quote_draft: {
        Args: {
          p_actor_id?: string | null
          p_expected_version: number
          p_lines?: Json | null
          p_org_id: string
          p_payload: Json
          p_quote_id: string
        }
        Returns: Json
      }
      get_quote_document: {
        Args: {
          p_actor_id?: string | null
          p_org_id: string
          p_quote_id: string
        }
        Returns: Json
      }
      soft_delete_quote_draft: {
        Args: {
          p_expected_version: number
          p_org_id: string
          p_quote_id: string
        }
        Returns: Json
      }
      accept_quote: {
        Args: {
          p_expected_version: number
          p_org_id: string
          p_quote_id: string
        }
        Returns: Json
      }
      accept_quote_idempotent: {
        Args: {
          p_expected_version: number
          p_idempotency_key_hash: string
          p_org_id: string
          p_quote_id: string
          p_request_hash: string
          p_route: string
          p_ttl_seconds?: number
        }
        Returns: Json
      }
      send_quote: {
        Args: {
          p_expected_version: number
          p_org_id: string
          p_quote_id: string
        }
        Returns: Json
      }
      reject_quote: {
        Args: {
          p_expected_version: number
          p_org_id: string
          p_quote_id: string
        }
        Returns: Json
      }
      create_invoice_draft: {
        Args: {
          p_actor_id?: string | null
          p_lines?: Json
          p_org_id: string
          p_payload: Json
        }
        Returns: Json
      }
      save_invoice_draft: {
        Args: {
          p_actor_id?: string | null
          p_expected_version: number
          p_invoice_id: string
          p_lines?: Json | null
          p_org_id: string
          p_payload: Json
        }
        Returns: Json
      }
      get_invoice_document: {
        Args: {
          p_actor_id?: string | null
          p_invoice_id: string
          p_org_id: string
        }
        Returns: Json
      }
      soft_delete_invoice_draft: {
        Args: {
          p_expected_version: number
          p_invoice_id: string
          p_org_id: string
        }
        Returns: Json
      }
      send_invoice: {
        Args: {
          p_expected_version: number
          p_invoice_id: string
          p_org_id: string
          p_sent_at?: string | null
        }
        Returns: Json
      }
      send_invoice_idempotent: {
        Args: {
          p_expected_version: number
          p_idempotency_key_hash: string
          p_invoice_id: string
          p_org_id: string
          p_request_hash: string
          p_route: string
          p_ttl_seconds?: number
          p_sent_at?: string | null
        }
        Returns: Json
      }
      void_invoice: {
        Args: {
          p_expected_version: number
          p_invoice_id: string
          p_org_id: string
          p_void_reason: string
        }
        Returns: Json
      }
      void_invoice_idempotent: {
        Args: {
          p_expected_version: number
          p_idempotency_key_hash: string
          p_invoice_id: string
          p_org_id: string
          p_request_hash: string
          p_route: string
          p_ttl_seconds?: number
          p_void_reason: string
        }
        Returns: Json
      }

      create_bill_draft: {
        Args: {
          p_lines?: Json
          p_org_id: string
          p_payload: Json
        }
        Returns: Json
      }
      save_bill_draft: {
        Args: {
          p_bill_id: string
          p_expected_version: number
          p_lines?: Json | null
          p_org_id: string
          p_payload: Json
        }
        Returns: Json
      }
      get_bill_document: {
        Args: {
          p_bill_id: string
          p_org_id: string
        }
        Returns: Json
      }
      soft_delete_bill_draft: {
        Args: {
          p_bill_id: string
          p_expected_version: number
          p_org_id: string
        }
        Returns: Json
      }
      receive_bill: {
        Args: {
          p_bill_id: string
          p_expected_version: number
          p_org_id: string
        }
        Returns: Json
      }
      receive_bill_idempotent: {
        Args: {
          p_bill_id: string
          p_expected_version: number
          p_idempotency_key_hash: string
          p_org_id: string
          p_request_hash: string
          p_route: string
          p_ttl_seconds?: number
        }
        Returns: Json
      }
      void_bill: {
        Args: {
          p_bill_id: string
          p_expected_version: number
          p_org_id: string
          p_void_reason: string
        }
        Returns: Json
      }
      void_bill_idempotent: {
        Args: {
          p_bill_id: string
          p_expected_version: number
          p_idempotency_key_hash: string
          p_org_id: string
          p_request_hash: string
          p_route: string
          p_ttl_seconds?: number
          p_void_reason: string
        }
        Returns: Json
      }
      soft_delete_vendor: {
        Args: {
          p_expected_version: number
          p_org_id: string
          p_vendor_id: string
        }
        Returns: undefined
      }
      set_vendor_bank_details: {
        Args: {
          p_bank_details: string
          p_expected_version: number
          p_org_id: string
          p_vendor_id: string
        }
        Returns: Json
      }
      clear_vendor_bank_details: {
        Args: {
          p_expected_version: number
          p_org_id: string
          p_vendor_id: string
        }
        Returns: Json
      }
      read_vendor_bank_details: {
        Args: {
          p_org_id: string
          p_vendor_id: string
        }
        Returns: Json
      }
      rotate_org_encryption_key: {
        Args: {
          p_org_id: string
        }
        Returns: Json
      }
      create_recurring_schedule_draft: {
        Args: {
          p_lines?: Json
          p_org_id: string
          p_payload: Json
        }
        Returns: Json
      }
      get_recurring_schedule_document: {
        Args: {
          p_org_id: string
          p_schedule_id: string
        }
        Returns: Json
      }
      save_recurring_schedule_draft: {
        Args: {
          p_expected_version: number
          p_lines?: Json | null
          p_org_id: string
          p_payload: Json
          p_schedule_id: string
        }
        Returns: Json
      }
      soft_delete_recurring_schedule_draft: {
        Args: {
          p_expected_version: number
          p_org_id: string
          p_schedule_id: string
        }
        Returns: undefined
      }
      activate_recurring_schedule: {
        Args: {
          p_expected_version: number
          p_org_id: string
          p_schedule_id: string
        }
        Returns: Json
      }
      pause_recurring_schedule: {
        Args: {
          p_expected_version: number
          p_org_id: string
          p_schedule_id: string
        }
        Returns: Json
      }
      resume_recurring_schedule: {
        Args: {
          p_expected_version: number
          p_org_id: string
          p_schedule_id: string
        }
        Returns: Json
      }
      cancel_recurring_schedule: {
        Args: {
          p_expected_version: number
          p_org_id: string
          p_schedule_id: string
        }
        Returns: Json
      }
      preview_recurring_schedule: {
        Args: {
          p_lines?: Json
          p_org_id: string
          p_payload: Json
        }
        Returns: Json
      }
      run_now_recurring_schedule: {
        Args: {
          p_expected_version: number
          p_idempotency_key_hash: string
          p_org_id: string
          p_request_hash: string
          p_route: string
          p_schedule_id: string
          p_ttl_seconds?: number
        }
        Returns: Json
      }
      recurring_schedule_lifecycle_idempotent: {
        Args: {
          p_command: string
          p_expected_version: number
          p_idempotency_key_hash: string
          p_org_id: string
          p_request_hash: string
          p_route: string
          p_schedule_id: string
          p_ttl_seconds?: number
        }
        Returns: Json
      }
      list_payments: {
        Args: {
          p_org_id: string
          p_limit?: number
          p_cursor_created_at?: string | null
          p_cursor_id?: string | null
          p_direction?: string | null
          p_status?: string | null
          p_client_id?: string | null
          p_vendor_id?: string | null
          p_invoice_id?: string | null
          p_bill_id?: string | null
        }
        Returns: PaymentRow[]
      }
      get_payment: {
        Args: {
          p_org_id: string
          p_payment_id: string
        }
        Returns: Json
      }
      create_payment: {
        Args: {
          p_allocations?: Json
          p_org_id: string
          p_payload: Json
        }
        Returns: Json
      }
      create_payment_idempotent: {
        Args: {
          p_allocations?: Json
          p_idempotency_key_hash: string
          p_org_id: string
          p_payload: Json
          p_request_hash: string
          p_route: string
          p_ttl_seconds?: number
        }
        Returns: Json
      }
      allocate_payment: {
        Args: {
          p_allocations: Json
          p_expected_version: number
          p_org_id: string
          p_payment_id: string
        }
        Returns: Json
      }
      allocate_payment_idempotent: {
        Args: {
          p_allocations: Json
          p_expected_version: number
          p_idempotency_key_hash: string
          p_org_id: string
          p_payment_id: string
          p_request_hash: string
          p_route: string
          p_ttl_seconds?: number
        }
        Returns: Json
      }
      reverse_payment: {
        Args: {
          p_expected_version: number
          p_org_id: string
          p_payment_id: string
          p_reason: string
        }
        Returns: Json
      }
      reverse_payment_idempotent: {
        Args: {
          p_expected_version: number
          p_idempotency_key_hash: string
          p_org_id: string
          p_payment_id: string
          p_reason: string
          p_request_hash: string
          p_route: string
          p_ttl_seconds?: number
        }
        Returns: Json
      }
      soft_delete_task: {
        Args: {
          p_expected_version: number
          p_org_id: string
          p_task_id: string
        }
        Returns: undefined
      }
      soft_delete_note: {
        Args: {
          p_expected_version: number
          p_note_id: string
          p_org_id: string
        }
        Returns: undefined
      }
      soft_delete_meeting: {
        Args: {
          p_expected_version: number
          p_meeting_id: string
          p_org_id: string
        }
        Returns: undefined
      }
      accept_meeting_task_proposal: {
        Args: {
          p_meeting_id: string
          p_org_id: string
          p_proposal_id: string
        }
        Returns: Json
      }
      replace_meeting_attendees: {
        Args: {
          p_actor_id?: string | null
          p_attendees: Json
          p_meeting_id: string
          p_org_id: string
        }
        Returns: Json
      }
      create_project_with_defaults: {
        Args: {
          p_actor_id?: string | null
          p_org_id: string
          p_payload: Json
        }
        Returns: Json
      }
      soft_delete_project: {
        Args: {
          p_expected_version: number
          p_org_id: string
          p_project_id: string
        }
        Returns: undefined
      }
      soft_delete_project_card: {
        Args: {
          p_card_id: string
          p_expected_version: number
          p_org_id: string
        }
        Returns: undefined
      }
      soft_delete_project_column: {
        Args: {
          p_column_id: string
          p_expected_version: number
          p_org_id: string
        }
        Returns: undefined
      }
      create_invoice_from_quote: {
        Args: {
          p_org_id: string
          p_quote_id: string
        }
        Returns: Json
      }
      soft_delete_contact: {
        Args: {
          p_contact_id: string
          p_expected_version: number
          p_org_id: string
        }
        Returns: undefined
      }
      create_contact_with_primary_client: {
        Args: {
          p_actor_id?: string | null
          p_client_id?: string | null
          p_org_id: string
          p_payload: Json
          p_set_client_id?: boolean
        }
        Returns: Json
      }
      update_contact_with_primary_client: {
        Args: {
          p_actor_id?: string | null
          p_client_id?: string | null
          p_contact_id: string
          p_expected_version: number
          p_org_id: string
          p_payload?: Json
          p_set_client_id?: boolean
        }
        Returns: Json
      }
      soft_delete_lead: {
        Args: {
          p_expected_version: number
          p_lead_id: string
          p_org_id: string
        }
        Returns: undefined
      }
      soft_delete_client: {
        Args: {
          p_client_id: string
          p_expected_version: number
          p_org_id: string
        }
        Returns: undefined
      }
      soft_delete_product: {
        Args: {
          p_expected_version: number
          p_org_id: string
          p_product_id: string
        }
        Returns: undefined
      }
      soft_delete_email_template: {
        Args: {
          p_expected_version: number
          p_org_id: string
          p_template_id: string
        }
        Returns: undefined
      }
      soft_delete_tag: {
        Args: {
          p_tag_id: string
          p_org_id: string
          p_expected_version: number
          p_actor_id?: string
        }
        Returns: undefined
      }
      list_entity_tags: {
        Args: {
          p_org_id: string
          p_entity_type: string
          p_entity_id: string
          p_actor_id?: string
        }
        Returns: Json
      }
      replace_entity_tags: {
        Args: {
          p_org_id: string
          p_entity_type: string
          p_entity_id: string
          p_tag_ids: string[]
          p_actor_id?: string
        }
        Returns: Json
      }
      soft_delete_campaign: {
        Args: {
          p_campaign_id: string
          p_org_id: string
          p_expected_version: number
        }
        Returns: undefined
      }
      replace_campaign_audience: {
        Args: {
          p_campaign_id: string
          p_org_id: string
          p_tag_ids: string[]
          p_entity_types: string[]
        }
        Returns: undefined
      }
      resolve_campaign_audience: {
        Args: {
          p_org_id: string
          p_tag_ids: string[]
          p_entity_types: string[]
          p_limit?: number
        }
        Returns: Array<{
          entity_type: string
          entity_id: string
          to_email: string | null
          to_name: string | null
          skip_reason: string | null
        }>
      }
      launch_campaign: {
        Args: {
          p_campaign_id: string
          p_org_id: string
          p_expected_version: number
          p_send_immediately?: boolean
        }
        Returns: CampaignRow
      }
      cancel_campaign: {
        Args: {
          p_campaign_id: string
          p_org_id: string
          p_expected_version: number
        }
        Returns: CampaignRow
      }
      resend_campaign: {
        Args: {
          p_campaign_id: string
          p_org_id: string
          p_expected_version: number
        }
        Returns: CampaignRow
      }
      claim_due_campaigns: {
        Args: { p_limit?: number }
        Returns: CampaignRow[]
      }
      claim_campaign_recipients: {
        Args: {
          p_campaign_id: string
          p_org_id: string
          p_limit?: number
        }
        Returns: CampaignRecipientRow[]
      }
      mark_campaign_recipient_result: {
        Args: {
          p_recipient_id: string
          p_org_id: string
          p_status: string
          p_error?: string | null
          p_email_message_id?: string | null
        }
        Returns: CampaignRecipientRow
      }
      finalize_campaign_if_done: {
        Args: {
          p_campaign_id: string
          p_org_id: string
        }
        Returns: CampaignRow
      }
      campaign_mailbox_quota_remaining: {
        Args: {
          p_org_id: string
          p_mailbox_id: string
        }
        Returns: number
      }
      campaign_consume_send_quota: {
        Args: {
          p_org_id: string
          p_mailbox_id: string
        }
        Returns: undefined
      }
      soft_delete_playbook: {
        Args: {
          p_expected_version: number
          p_org_id: string
          p_playbook_id: string
        }
        Returns: undefined
      }
      start_playbook_run_manual: {
        Args: {
          p_org_id: string
          p_playbook_id: string
          p_root_entity_type?: string | null
          p_root_entity_id?: string | null
          p_trigger_payload?: Json
        }
        Returns: Json
      }
      start_playbook_run: {
        Args: {
          p_org_id: string
          p_playbook_id: string
          p_trigger_kind: string
          p_root_entity_type?: string | null
          p_root_entity_id?: string | null
          p_trigger_payload?: Json
          p_require_active?: boolean
        }
        Returns: Json
      }
      dispatch_playbook_triggers: {
        Args: {
          p_org_id: string
          p_trigger_kind: string
          p_root_entity_type: string
          p_root_entity_id: string
          p_trigger_payload?: Json
        }
        Returns: Json
      }
      list_playbook_client_contact_ids: {
        Args: {
          p_org_id: string
          p_client_id: string
        }
        Returns: string[]
      }
      cancel_playbook_run: {
        Args: {
          p_org_id: string
          p_run_id: string
        }
        Returns: undefined
      }
      claim_due_playbook_runs: {
        Args: {
          p_limit?: number
        }
        Returns: PlaybookRunRow[]
      }
      create_playbook_timeline_note: {
        Args: {
          p_org_id: string
          p_entity_type: string
          p_entity_id: string
          p_title: string
          p_body?: string | null
          p_payload?: Json
        }
        Returns: Json
      }
      create_playbook_notification: {
        Args: {
          p_org_id: string
          p_recipient_membership_id: string
          p_run_id: string
          p_title: string
          p_body?: string | null
          p_payload?: Json
          p_source_id?: string | null
        }
        Returns: string
      }
      resolve_playbook_entity_email: {
        Args: {
          p_org_id: string
          p_entity_type: string
          p_entity_id: string
        }
        Returns: string | null
      }
      browse_entity_documents: {
        Args: {
          p_org_id: string
          p_entity_type: string
          p_entity_id: string
          p_folder_id?: string | null
        }
        Returns: Json
      }
      create_document_folder: {
        Args: {
          p_org_id: string
          p_entity_type: string
          p_entity_id: string
          p_name: string
          p_parent_id?: string | null
          p_actor_id?: string | null
        }
        Returns: Json
      }
      ensure_document_folder_path: {
        Args: {
          p_org_id: string
          p_entity_type: string
          p_entity_id: string
          p_segments: string[]
          p_parent_id?: string | null
          p_create_missing?: boolean
          p_actor_id?: string | null
        }
        Returns: Json
      }
      rename_document_folder: {
        Args: {
          p_org_id: string
          p_folder_id: string
          p_expected_version: number
          p_name: string
        }
        Returns: Json
      }
      move_document_folder: {
        Args: {
          p_org_id: string
          p_folder_id: string
          p_expected_version: number
          p_parent_id?: string | null
        }
        Returns: Json
      }
      soft_delete_document_folder: {
        Args: {
          p_org_id: string
          p_folder_id: string
          p_expected_version: number
        }
        Returns: Json
      }
      restore_document_folder: {
        Args: {
          p_org_id: string
          p_folder_id: string
          p_expected_version: number
        }
        Returns: Json
      }
      create_document_upload_intent: {
        Args: {
          p_org_id: string
          p_entity_type: string
          p_entity_id: string
          p_folder_id?: string | null
          p_name: string
          p_category: string
          p_mime_type: string
          p_size_bytes: number
          p_sha256: string
          p_notes?: string | null
          p_actor_id?: string | null
        }
        Returns: Json
      }
      finalize_document_upload: {
        Args: {
          p_org_id: string
          p_document_id: string
          p_expected_size_bytes?: number | null
          p_expected_sha256?: string | null
          p_actor_id?: string | null
        }
        Returns: Json
      }
      soft_delete_document: {
        Args: {
          p_org_id: string
          p_document_id: string
          p_expected_version: number
        }
        Returns: Json
      }
      restore_document: {
        Args: {
          p_org_id: string
          p_document_id: string
          p_expected_version: number
        }
        Returns: Json
      }
      rename_document: {
        Args: {
          p_org_id: string
          p_document_id: string
          p_expected_version: number
          p_name: string
        }
        Returns: Json
      }
      move_document_link: {
        Args: {
          p_org_id: string
          p_document_id: string
          p_entity_type: string
          p_entity_id: string
          p_expected_version: number
          p_folder_id?: string | null
          p_actor_id?: string | null
        }
        Returns: Json
      }
      reap_expired_document_uploads: {
        Args: Record<string, never>
        Returns: Json
      }
      get_calendar_connection: {
        Args: { p_org_id: string; p_provider?: string | null }
        Returns: Json
      }
      create_calendar_oauth_state: {
        Args: { p_org_id: string; p_state: string; p_ttl_seconds?: number }
        Returns: undefined
      }
      consume_calendar_oauth_state: {
        Args: { p_org_id: string; p_state: string }
        Returns: Json
      }
      upsert_calendar_connection_tokens: {
        Args: {
          p_org_id: string
          p_token_blob: string
          p_account_email?: string | null
          p_external_account_id?: string | null
          p_calendar_id?: string | null
          p_provider?: string
        }
        Returns: Json
      }
      upsert_calendar_caldav_connection: {
        Args: {
          p_org_id: string
          p_caldav_url: string
          p_username: string
          p_password?: string | null
          p_calendar_id?: string | null
        }
        Returns: Json
      }
      disconnect_calendar_connection: {
        Args: { p_org_id: string; p_provider?: string }
        Returns: undefined
      }
      read_calendar_connection_credentials: {
        Args: { p_connection_id: string }
        Returns: Json
      }
      set_calendar_connection_error: {
        Args: { p_connection_id: string; p_error_code: string | null }
        Returns: undefined
      }
      get_mailbox_account: {
        Args: { p_org_id: string }
        Returns: Json
      }
      update_mailbox_sync_interval: {
        Args: { p_org_id: string; p_sync_interval_minutes: number }
        Returns: Json
      }
      upsert_mailbox_account: {
        Args: {
          p_org_id: string
          p_email_address: string
          p_from_name: string | null
          p_imap_host: string
          p_imap_port: number
          p_imap_security: string
          p_smtp_host: string
          p_smtp_port: number
          p_smtp_security: string
          p_username: string
          p_password?: string | null
        }
        Returns: Json
      }
      upsert_mailbox_account_oauth: {
        Args: {
          p_org_id: string
          p_provider: string
          p_token_blob: string
          p_email_address: string
          p_from_name?: string | null
          p_imap_host?: string | null
          p_imap_port?: number | null
          p_imap_security?: string | null
          p_smtp_host?: string | null
          p_smtp_port?: number | null
          p_smtp_security?: string | null
          p_username?: string | null
        }
        Returns: Json
      }
      create_mailbox_oauth_state: {
        Args: {
          p_org_id: string
          p_state: string
          p_provider: string
          p_ttl_seconds?: number
        }
        Returns: undefined
      }
      consume_mailbox_oauth_state: {
        Args: { p_org_id: string; p_state: string }
        Returns: Json
      }
      update_mailbox_oauth_token_blob: {
        Args: { p_mailbox_id: string; p_token_blob: string }
        Returns: undefined
      }
      disconnect_mailbox_account: {
        Args: { p_org_id: string }
        Returns: undefined
      }
      mailbox_credentials_present: {
        Args: { p_org_id: string; p_password?: string | null }
        Returns: boolean
      }
      list_ai_integrations: {
        Args: { p_org_id: string }
        Returns: Json
      }
      upsert_ai_integration: {
        Args: { p_org_id: string; p_provider: string; p_api_key: string }
        Returns: Json
      }
      set_ai_integration_model: {
        Args: { p_org_id: string; p_provider: string; p_model: string }
        Returns: Json
      }
      disconnect_ai_integration: {
        Args: { p_org_id: string; p_provider: string }
        Returns: undefined
      }
      get_ai_org_prompts: {
        Args: { p_org_id: string }
        Returns: Json
      }
      upsert_ai_org_prompts: {
        Args: { p_org_id: string; p_prompts: Json }
        Returns: Json
      }
      read_ai_integration_credentials: {
        Args: { p_org_id: string; p_provider: string }
        Returns: Json
      }
      get_org_invoice_email_account: {
        Args: { p_org_id: string }
        Returns: Json
      }
      upsert_org_invoice_email_account: {
        Args: {
          p_org_id: string
          p_from_address: string
          p_from_name: string | null
          p_reply_to: string | null
          p_smtp_host: string
          p_smtp_port: number
          p_smtp_security: string
          p_username: string
          p_password?: string | null
          p_subject_template?: string | null
          p_body_template?: string | null
          p_copy_enabled?: boolean
          p_copy_recipients?: string[]
          p_copy_subject_template?: string | null
          p_copy_body_template?: string | null
        }
        Returns: Json
      }
      record_invoice_copy_email_audit: {
        Args: {
          p_org_id: string
          p_invoice_id: string
          p_action: string
          p_metadata?: Json
        }
        Returns: string
      }
      disconnect_org_invoice_email_account: {
        Args: { p_org_id: string }
        Returns: undefined
      }
      mark_org_invoice_email_test_result: {
        Args: {
          p_org_id: string
          p_ok: boolean
          p_error_code?: string | null
          p_error_message?: string | null
        }
        Returns: Json
      }
      read_org_invoice_email_credentials: {
        Args: { p_org_id: string }
        Returns: Json
      }
      org_invoice_email_is_configured: {
        Args: { p_org_id: string }
        Returns: boolean
      }
      claim_recurring_invoice_deliveries: {
        Args: { p_limit?: number; p_claimed_by?: string | null }
        Returns: Json
      }
      complete_recurring_invoice_delivery: {
        Args: { p_run_id: string; p_org_id: string }
        Returns: Json
      }
      fail_recurring_invoice_delivery: {
        Args: {
          p_run_id: string
          p_org_id: string
          p_error_code: string
          p_error_message: string
          p_retry_seconds?: number
        }
        Returns: Json
      }
      retry_recurring_invoice_delivery: {
        Args: { p_run_id: string; p_org_id: string }
        Returns: Json
      }
      process_due_recurring_schedules: {
        Args: { p_limit?: number; p_claimed_by?: string | null }
        Returns: Json
      }
      verify_recurring_invoices_cron_secret: {
        Args: { p_supplied: string }
        Returns: boolean
      }
      get_email_message_ai_context: {
        Args: { p_org_id: string; p_message_id: string }
        Returns: Json
      }
      claim_mailbox_sync_lease: {
        Args: {
          p_mailbox_id: string
          p_holder: string
          p_lease_seconds?: number
        }
        Returns: Json
      }
      read_mailbox_sync_credentials: {
        Args: { p_mailbox_id: string; p_org_id?: string | null }
        Returns: Json
      }
      begin_email_reply_idempotent: {
        Args: {
          p_org_id: string
          p_parent_message_id: string
          p_idempotency_key_hash: string
          p_request_hash: string
          p_route: string
          p_ttl_seconds?: number
        }
        Returns: Json
      }
      abort_email_reply_idempotent: {
        Args: { p_org_id: string; p_idempotency_key_hash: string }
        Returns: undefined
      }
      finish_email_reply_idempotent: {
        Args: {
          p_org_id: string
          p_parent_message_id: string
          p_body_text: string
          p_body_html: string | null
          p_subject: string
          p_provider_message_id: string
          p_status: string
          p_failure_code: string | null
          p_idempotency_key_hash: string
        }
        Returns: Json
      }
      begin_email_compose_idempotent: {
        Args: {
          p_org_id: string
          p_entity_type: string
          p_entity_id: string
          p_idempotency_key_hash: string
          p_request_hash: string
          p_route: string
          p_ttl_seconds?: number
          p_to_address?: string | null
          p_allow_external_recipients?: boolean
        }
        Returns: Json
      }
      abort_email_compose_idempotent: {
        Args: { p_org_id: string; p_idempotency_key_hash: string }
        Returns: undefined
      }
      finish_email_compose_idempotent: {
        Args: {
          p_org_id: string
          p_entity_type: string
          p_entity_id: string
          p_to_address: string
          p_subject: string
          p_body_text: string
          p_body_html: string | null
          p_provider_message_id: string
          p_status: string
          p_failure_code: string | null
          p_idempotency_key_hash: string
        }
        Returns: Json
      }
      create_email_compose_suggestion: {
        Args: {
          p_org_id: string
          p_entity_type: string
          p_entity_id: string
          p_output_text: string
          p_model_provider: string
          p_model_name: string
          p_variant?: string
          p_prompt_version?: string | null
        }
        Returns: Json
      }
      release_mailbox_sync_lease: {
        Args: {
          p_mailbox_id: string
          p_holder: string
          p_ok: boolean
          p_error_code?: string | null
          p_auth_failed?: boolean
        }
        Returns: undefined
      }
      list_mailboxes_due_for_sync: {
        Args: { p_limit?: number }
        Returns: Json
      }
      upsert_inbound_email_message: {
        Args: {
          p_org_id: string
          p_mailbox_id: string
          p_provider_message_id: string
          p_provider_thread_id: string
          p_from_address: string
          p_from_name: string
          p_to_addresses: Json
          p_subject: string
          p_body_text: string
          p_preview_text: string
          p_received_at: string
          p_body_truncated?: boolean
          p_body_html?: string | null
          p_cc_addresses?: Json
          p_metadata?: Json
          p_imap_uid?: number | null
        }
        Returns: Json
      }
      advance_mailbox_sync_cursor: {
        Args: {
          p_mailbox_id: string
          p_uidvalidity: number
          p_uid: number
          p_mode: string
          p_catchup_complete?: boolean
        }
        Returns: Json
      }
      set_mailbox_sync_catchup: {
        Args: {
          p_mailbox_id: string
          p_uidvalidity: number
          p_catchup_complete: boolean
        }
        Returns: undefined
      }
      reset_mailbox_sync_cursor: {
        Args: {
          p_mailbox_id: string
          p_uidvalidity?: number | null
        }
        Returns: undefined
      }
      relink_mailbox_email_messages: {
        Args: { p_org_id: string; p_mailbox_id: string }
        Returns: Json
      }
      relink_entity_email_messages: {
        Args: {
          p_org_id: string
          p_entity_type: string
          p_entity_id: string
        }
        Returns: Json
      }
      share_email_message_to_timeline: {
        Args: {
          p_org_id: string
          p_message_id: string
          p_entity_type: string
          p_entity_id: string
        }
        Returns: Json
      }
      create_email_reply_suggestion: {
        Args: {
          p_org_id: string
          p_message_id: string
          p_output_text: string
          p_model_provider: string
          p_model_name: string
          p_variant?: string
          p_prompt_text?: string | null
          p_prompt_version?: string | null
        }
        Returns: Json
      }
      create_invoice_chase_suggestion: {
        Args: {
          p_org_id: string
          p_invoice_id: string
          p_output_text: string
          p_model_provider: string
          p_model_name: string
          p_variant?: string
          p_prompt_version?: string | null
        }
        Returns: Json
      }
      decide_ai_suggestion: {
        Args: {
          p_org_id: string
          p_suggestion_id: string
          p_decision: string
          p_accepted_text?: string | null
        }
        Returns: Json
      }
      list_entity_email_messages: {
        Args: {
          p_org_id: string
          p_entity_type: string
          p_entity_id: string
          p_limit?: number
        }
        Returns: Json
      }
      list_my_email_messages: {
        Args: {
          p_org_id: string
          p_limit?: number
          p_cursor_received_at?: string | null
          p_cursor_id?: string | null
        }
        Returns: Json
      }
      list_my_notifications: {
        Args: {
          p_org_id: string
          p_limit?: number
          p_cursor_created_at?: string | null
          p_cursor_id?: string | null
        }
        Returns: Json
      }
      list_org_members: {
        Args: { p_org_id: string }
        Returns: Json
      }
      dashboard_money_summary: {
        Args: { p_org_id: string }
        Returns: Json
      }
      mark_notification_read: {
        Args: {
          p_org_id: string
          p_notification_id: string
        }
        Returns: Json
      }
      count_my_unread_notifications: {
        Args: { p_org_id: string }
        Returns: number
      }
      create_org_api_key: {
        Args: {
          p_org_id: string
          p_name: string
          p_role?: string
          p_expires_at?: string | null
        }
        Returns: Json
      }
      list_org_api_keys: {
        Args: { p_org_id: string }
        Returns: Json
      }
      revoke_org_api_key: {
        Args: { p_org_id: string; p_key_id: string }
        Returns: Json
      }
      resolve_api_key_by_hash: {
        Args: { p_key_hash: string }
        Returns: Json
      }
      touch_api_key_last_used: {
        Args: { p_key_id: string }
        Returns: undefined
      }
      get_org_agent_email_account: {
        Args: { p_org_id: string }
        Returns: Json
      }
      upsert_org_agent_email_account: {
        Args: {
          p_org_id: string
          p_email_address: string
          p_display_name: string | null
          p_reply_to: string | null
          p_smtp_host: string
          p_smtp_port: number
          p_smtp_security: string
          p_smtp_username: string
          p_smtp_password: string | null
          p_inbound_enabled: boolean
          p_imap_host: string | null
          p_imap_port: number | null
          p_imap_security: string
          p_imap_username: string | null
          p_imap_password: string | null
          p_sync_interval_minutes: number
          p_inbound_instructions: string | null
        }
        Returns: Json
      }
      delete_org_agent_email_account: {
        Args: { p_org_id: string }
        Returns: Json
      }
      record_org_agent_email_test: {
        Args: {
          p_org_id: string
          p_ok: boolean
          p_error_code: string | null
          p_error_message: string | null
        }
        Returns: Json
      }
      list_org_agent_email_runs: {
        Args: { p_org_id: string; p_limit?: number }
        Returns: Json
      }
      read_org_agent_email_credentials: {
        Args: { p_org_id: string }
        Returns: Json
      }
      create_org_agent_email_oauth_state: {
        Args: {
          p_org_id: string
          p_state: string
          p_provider: string
          p_ttl_seconds?: number
        }
        Returns: undefined
      }
      consume_org_agent_email_oauth_state: {
        Args: {
          p_org_id: string
          p_state: string
        }
        Returns: Json
      }
      upsert_org_agent_email_oauth: {
        Args: {
          p_org_id: string
          p_provider: string
          p_token_blob: string
          p_email_address: string
          p_display_name?: string | null
          p_smtp_host?: string | null
          p_smtp_port?: number | null
          p_smtp_security?: string | null
          p_imap_host?: string | null
          p_imap_port?: number | null
          p_imap_security?: string | null
          p_username?: string | null
        }
        Returns: Json
      }
      update_org_agent_email_oauth_token_blob: {
        Args: {
          p_org_id: string
          p_token_blob: string
        }
        Returns: undefined
      }
      claim_agent_email_sync_lease: {
        Args: { p_account_id: string; p_holder: string; p_lease_seconds?: number }
        Returns: Json
      }
      release_agent_email_sync_lease: {
        Args: {
          p_account_id: string
          p_holder: string
          p_uidvalidity: number | null
          p_high_uid: number | null
          p_catchup_complete: boolean
          p_error_code: string | null
          p_error_message: string | null
        }
        Returns: Json
      }
      create_assistant_scheduled_job: {
        Args: {
          p_org_id: string
          p_name: string
          p_prompt: string
          p_schedule_type: string
          p_run_at?: string | null
          p_frequency?: string | null
          p_interval_count?: number
          p_weekdays?: number[] | null
          p_day_of_month?: number | null
          p_month_of_year?: number | null
          p_month_end_policy?: string
          p_local_run_time?: string
          p_timezone?: string | null
          p_start_on?: string | null
          p_end_on?: string | null
          p_max_occurrences?: number | null
          p_delivery_channel?: string
          p_thread_mode?: string | null
        }
        Returns: Json
      }
      update_assistant_scheduled_job: {
        Args: {
          p_org_id: string
          p_job_id: string
          p_expected_version: number
          p_patch: Json
        }
        Returns: Json
      }
      delete_assistant_scheduled_job: {
        Args: {
          p_org_id: string
          p_job_id: string
          p_expected_version: number
        }
        Returns: Json
      }
      claim_due_assistant_jobs: {
        Args: {
          p_limit?: number
          p_claimed_by?: string
          p_lease_seconds?: number
        }
        Returns: Json
      }
      claim_manual_assistant_job: {
        Args: {
          p_org_id: string
          p_job_id: string
          p_owner_membership_id: string
          p_claimed_by?: string
          p_lease_seconds?: number
        }
        Returns: Json
      }
      complete_assistant_job_run: {
        Args: {
          p_run_id: string
          p_status: string
          p_summary_preview?: string | null
          p_assistant_thread_id?: string | null
          p_assistant_message_id?: string | null
          p_tool_calls_used?: string[]
          p_blocked_tools?: string[]
          p_in_app_notified?: boolean
          p_email_sent?: boolean
          p_email_run_id?: string | null
          p_delivery_warning?: string | null
          p_error_code?: string | null
          p_error_message?: string | null
        }
        Returns: Json
      }
      create_assistant_job_notification: {
        Args: {
          p_org_id: string
          p_recipient_membership_id: string
          p_kind: string
          p_run_id: string
          p_title: string
          p_body?: string | null
          p_payload?: Json
        }
        Returns: string
      }
      create_assistant_email_notification: {
        Args: {
          p_org_id: string
          p_recipient_membership_id: string
          p_source_id: string
          p_title: string
          p_body?: string | null
          p_payload?: Json
        }
        Returns: string
      }
      verify_assistant_jobs_cron_secret: {
        Args: { p_supplied: string }
        Returns: boolean
      }
      list_agent_email_accounts_due_for_sync: {
        Args: { p_limit?: number }
        Returns: Json
      }
      resolve_org_member_by_email: {
        Args: { p_org_id: string; p_email: string }
        Returns: Json
      }
      list_org_member_directory: {
        Args: { p_org_id: string }
        Returns: Json
      }
    }
    Enums: Record<string, never>
    CompositeTypes: Record<string, never>
  }
}
