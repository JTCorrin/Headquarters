import type { MembershipRole, ThemeOption } from '$lib/schemas/organisation.js';

/** Opaque cursor pagination metadata returned by list endpoints. */
export interface ApiListMeta {
	next_cursor?: string | null;
}

export interface ApiEnvelope<T> {
	data: T;
	meta?: ApiListMeta;
}

export interface ApiErrorBody {
	error: {
		code: string;
		message: string;
		fields?: Record<string, string>;
		request_id?: string;
	};
}

export interface ApiOrganisationSummary {
	id: string;
	name: string;
	slug: string;
	logo_path: string | null;
	/** Short-lived signed URL when logo_path is set. */
	logo_url?: string | null;
	default_currency: string;
	timezone: string;
	locale: string;
	country_code: string;
	theme_default: ThemeOption;
	version?: number;
}

export interface ApiMembershipSummary {
	id: string;
	role: MembershipRole;
	status: string;
	joined_at: string | null;
}

export interface ApiOrganisationMembership {
	membership: ApiMembershipSummary;
	organisation: ApiOrganisationSummary;
}

export interface ApiOrganisationCreateBody {
	name: string;
	slug: string;
	country_code: string;
	default_currency: string;
	timezone: string;
	locale: string;
}

export interface ApiOrganisationCreateResult {
	organisation: ApiOrganisationSummary;
	membership: ApiMembershipSummary;
}

export interface ApiOrganisationConfiguration {
	id: string;
	name: string;
	legal_name: string | null;
	slug: string;
	logo_path: string | null;
	/** Short-lived signed URL when logo_path is set. */
	logo_url?: string | null;
	billing_email: string | null;
	phone: string | null;
	website_url: string | null;
	tax_identifier: string | null;
	registration_number: string | null;
	address_line1: string | null;
	address_line2: string | null;
	city: string | null;
	region: string | null;
	postal_code: string | null;
	default_currency: string;
	timezone: string;
	locale: string;
	country_code: string;
	theme_default: ThemeOption;
	business_summary?: string | null;
	settings: unknown;
	version: number;
	created_at: string;
	updated_at: string;
	deleted_at: string | null;
}

export type ApiOrganisationConfigurationPatch = Partial<{
	name: string;
	legal_name: string | null;
	logo_path: string | null;
	billing_email: string | null;
	phone: string | null;
	website_url: string | null;
	tax_identifier: string | null;
	registration_number: string | null;
	address_line1: string | null;
	address_line2: string | null;
	city: string | null;
	region: string | null;
	postal_code: string | null;
	default_currency: string;
	timezone: string;
	locale: string;
	country_code: string;
	theme_default: ThemeOption;
	business_summary?: string | null;
	settings: unknown;
}>;

/** Letterhead fields readable by any active org member (quotes/invoices PDF). */
export interface ApiOrganisationBranding {
	id: string;
	name: string;
	legal_name: string | null;
	slug: string;
	logo_path: string | null;
	logo_url: string | null;
	billing_email: string | null;
	phone: string | null;
	website_url: string | null;
	tax_identifier: string | null;
	registration_number: string | null;
	address_line1: string | null;
	address_line2: string | null;
	city: string | null;
	region: string | null;
	postal_code: string | null;
	country_code: string;
	version: number;
}

export interface ApiOrganisationLogoUploadIntentBody {
	mime_type: string;
	size_bytes: number;
}

export interface ApiOrganisationLogoUploadIntent {
	bucket: string;
	path: string;
	upload: {
		signed_url: string;
		token: string;
		path: string;
		expires_in: number;
	};
}

export interface ApiOrganisationLogoFinalizeBody {
	path: string;
}

export interface ApiTaxRate {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	name: string;
	rate_percent: number;
	is_default: boolean;
	active: boolean;
}

export interface ApiTaxRateCreateBody {
	name: string;
	rate_percent: number;
	is_default?: boolean;
	active?: boolean;
}

export type ApiTaxRatePatchBody = Partial<ApiTaxRateCreateBody>;

export interface ApiProfilePreferences {
	theme_preference: ThemeOption | null;
	locale: string | null;
	timezone: string | null;
}

export interface ApiProfilePreferencesPatch {
	theme_preference: ThemeOption | null;
}

export type ApiProductType = 'product' | 'service';
export type ApiProductStatus = 'active' | 'archived';

export interface ApiProductCategory {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	name: string;
	description: string | null;
	position: number;
}

export interface ApiProductCategoryListParams {
	limit?: number;
	cursor?: string;
}

export interface ApiProductCategoryCreateBody {
	name: string;
	description?: string | null;
	position?: number;
}

export interface ApiProduct {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	sku: string;
	name: string;
	description: string | null;
	category_id: string | null;
	product_type: ApiProductType;
	unit_name: string | null;
	unit_price_cents: number;
	cost_price_cents: number | null;
	currency: string;
	tax_rate_id: string | null;
	track_stock: boolean;
	stock_qty: number;
	low_stock_at: number | null;
	status: ApiProductStatus;
	metadata: unknown;
}

export interface ApiProductCreateBody {
	sku: string;
	name: string;
	description?: string | null;
	category_id?: string | null;
	product_type?: ApiProductType;
	unit_name?: string | null;
	unit_price_cents: number;
	cost_price_cents?: number | null;
	currency?: string;
	tax_rate_id?: string | null;
	track_stock?: boolean;
	low_stock_at?: number | null;
	status?: ApiProductStatus;
	metadata?: unknown;
}

export type ApiProductUpdateBody = Partial<ApiProductCreateBody>;

export interface ApiProductListParams {
	limit?: number;
	cursor?: string;
	status?: ApiProductStatus;
}

export type ApiProductAdjustReason = 'opening' | 'adjustment' | 'invoice' | 'return' | 'void';

export interface ApiProductAdjustStockBody {
	quantity_delta: number;
	reason?: ApiProductAdjustReason;
	note?: string | null;
	occurred_at?: string;
}

export type ApiQuoteStatus = 'draft' | 'sent' | 'accepted' | 'rejected' | 'expired' | 'void';

export interface ApiQuote {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	number: string;
	title: string;
	client_id: string | null;
	lead_id: string | null;
	contact_id: string | null;
	owner_membership_id: string | null;
	status: ApiQuoteStatus;
	currency: string;
	issue_on: string;
	valid_until: string | null;
	subtotal_cents: number;
	discount_cents: number;
	tax_cents: number;
	total_cents: number;
	party_snapshot: unknown;
	terms: string | null;
	notes: string | null;
	internal_notes: string | null;
	sent_at: string | null;
	viewed_at: string | null;
	accepted_at: string | null;
	rejected_at: string | null;
	converted_invoice_id: string | null;
}

export interface ApiQuoteLine {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	version: number;
	quote_id: string;
	product_id: string | null;
	sku_snapshot: string | null;
	description: string;
	quantity: number;
	unit_price_cents: number;
	discount_percent: number;
	tax_rate_percent: number;
	subtotal_cents: number;
	tax_cents: number;
	total_cents: number;
	position: number;
}

/** Recipient row on quote / invoice / recurring documents (junction). */
export interface ApiDocumentRecipient {
	id?: string;
	org_id?: string;
	contact_id: string;
	position?: number;
	is_billing: boolean;
	created_at?: string;
	updated_at?: string;
	created_by?: string | null;
	updated_by?: string | null;
	quote_id?: string;
	invoice_id?: string;
	schedule_id?: string;
}

/** Draft create/save replace payload for document recipients. */
export interface ApiDocumentRecipientInput {
	contact_id: string;
	is_billing?: boolean;
}

export type ApiQuoteDocument = ApiQuote & {
	lines: ApiQuoteLine[];
	recipients?: ApiDocumentRecipient[];
};

/** Product line — description/unit price may be inherited server-side from the product. */
export interface ApiQuoteProductLineInput {
	product_id: string;
	quantity: number;
	description?: string;
	unit_price_cents?: number;
	discount_percent?: number;
	tax_rate_percent?: number;
	position?: number;
}

/** Free-text line — description and unit_price_cents are required by the API. */
export interface ApiQuoteFreeTextLineInput {
	product_id?: null;
	description: string;
	quantity: number;
	unit_price_cents: number;
	discount_percent?: number;
	tax_rate_percent?: number;
	position?: number;
}

export type ApiQuoteLineInput = ApiQuoteProductLineInput | ApiQuoteFreeTextLineInput;

interface ApiQuoteWritableFields {
	currency?: string;
	contact_id?: string | null;
	recipients?: ApiDocumentRecipientInput[];
	owner_membership_id?: string | null;
	issue_on?: string;
	valid_until?: string | null;
	discount_cents?: number;
	terms?: string | null;
	notes?: string | null;
	internal_notes?: string | null;
}

/**
 * Create requires a party: client_id or lead_id (server also rejects neither).
 * Runtime cross-field checks remain server-owned.
 */
export type ApiQuoteCreateBody = ApiQuoteWritableFields & {
	title: string;
	lines: ApiQuoteLineInput[];
} & ({ client_id: string; lead_id?: null } | { lead_id: string; client_id?: null });

export type ApiQuoteUpdateBody = ApiQuoteWritableFields & {
	title?: string;
	client_id?: string | null;
	lead_id?: string | null;
	lines?: ApiQuoteLineInput[];
};

export interface ApiQuoteListParams {
	limit?: number;
	cursor?: string;
	/** Optional status filter (`draft` or `accepted`). */
	status?: 'draft' | 'accepted';
	/** Optional client filter for Client Money tab. */
	client_id?: string;
}

export type ApiInvoiceStatus = 'draft' | 'sent' | 'partial' | 'paid' | 'void';
export type ApiInvoiceSource = 'manual' | 'quote' | 'recurring';

export interface ApiInvoice {
	/** Live client name included by the list endpoint, including for drafts without a snapshot. */
	client?: { name: string } | null;
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	number: string;
	client_id: string;
	contact_id: string | null;
	quote_id: string | null;
	owner_membership_id: string | null;
	source: ApiInvoiceSource;
	recurring_run_id: string | null;
	billing_period_start: string | null;
	billing_period_end: string | null;
	status: ApiInvoiceStatus;
	currency: string;
	issue_on: string;
	due_on: string;
	purchase_order_number: string | null;
	subtotal_cents: number;
	discount_cents: number;
	tax_cents: number;
	total_cents: number;
	paid_cents: number;
	balance_due_cents: number;
	party_snapshot: unknown;
	payment_terms: string | null;
	notes: string | null;
	internal_notes: string | null;
	sent_at: string | null;
	viewed_at: string | null;
	paid_at: string | null;
	voided_at: string | null;
	void_reason: string | null;
}

export interface ApiInvoiceLine {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	version: number;
	invoice_id: string;
	product_id: string | null;
	sku_snapshot: string | null;
	description: string;
	quantity: number;
	unit_price_cents: number;
	discount_percent: number;
	tax_rate_percent: number;
	subtotal_cents: number;
	tax_cents: number;
	total_cents: number;
	position: number;
}

export type ApiInvoiceDocument = ApiInvoice & {
	lines: ApiInvoiceLine[];
	recipients?: ApiDocumentRecipient[];
};

/** Product line — description/unit price may be inherited server-side from the product. */
export interface ApiInvoiceProductLineInput {
	product_id: string;
	quantity: number;
	description?: string;
	unit_price_cents?: number;
	discount_percent?: number;
	tax_rate_percent?: number;
	position?: number;
}

/** Free-text line — description and unit_price_cents are required by the API. */
export interface ApiInvoiceFreeTextLineInput {
	product_id?: null;
	description: string;
	quantity: number;
	unit_price_cents: number;
	discount_percent?: number;
	tax_rate_percent?: number;
	position?: number;
}

export type ApiInvoiceLineInput = ApiInvoiceProductLineInput | ApiInvoiceFreeTextLineInput;

interface ApiInvoiceWritableFields {
	/** Optional custom number on create (auto-allocated if omitted); editable while in draft. */
	number?: string;
	currency?: string;
	contact_id?: string | null;
	recipients?: ApiDocumentRecipientInput[];
	owner_membership_id?: string | null;
	issue_on?: string;
	due_on?: string;
	purchase_order_number?: string | null;
	discount_cents?: number;
	payment_terms?: string | null;
	notes?: string | null;
	internal_notes?: string | null;
}

export type ApiInvoiceCreateBody = ApiInvoiceWritableFields & {
	client_id: string;
	lines: ApiInvoiceLineInput[];
};

export type ApiInvoiceUpdateBody = ApiInvoiceWritableFields & {
	client_id?: string;
	lines?: ApiInvoiceLineInput[];
};

export interface ApiInvoiceFromQuoteBody {
	quote_id: string;
}

export interface ApiInvoiceVoidBody {
	void_reason: string;
}

export interface ApiInvoiceSendBody {
	/** Optional ISO timestamptz override for migration. */
	sent_at?: string;
}

/** Status-only mark-as-sent (no email). Same optional body as send. */
export type ApiInvoiceMarkSentBody = ApiInvoiceSendBody;

export interface ApiInvoiceListParams {
	limit?: number;
	cursor?: string;
	/** Optional user-selected status filter; omit to list all statuses. */
	status?: ApiInvoiceStatus;
	/** Optional client filter for Client Money tab. */
	client_id?: string;
}

export type ApiVendorStatus = 'active' | 'inactive' | 'archived';

export interface ApiVendor {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	name: string;
	status: ApiVendorStatus;
	primary_email: string | null;
	phone: string | null;
	website_url: string | null;
	tax_identifier: string | null;
	default_currency: string | null;
	payment_terms_days: number | null;
	notes: string | null;
	metadata: Record<string, unknown>;
}

export interface ApiVendorListParams {
	limit?: number;
	cursor?: string;
}

export interface ApiVendorCreateBody {
	name: string;
	status?: ApiVendorStatus;
	primary_email?: string | null;
	phone?: string | null;
	website_url?: string | null;
	tax_identifier?: string | null;
	default_currency?: string | null;
	payment_terms_days?: number | null;
	notes?: string | null;
	metadata?: Record<string, unknown>;
}

export type ApiVendorUpdateBody = Partial<ApiVendorCreateBody>;

export type ApiBillStatus = 'draft' | 'received' | 'scheduled' | 'partial' | 'paid' | 'void';

export interface ApiBill {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	vendor_id: string;
	number: string;
	internal_reference: string | null;
	status: ApiBillStatus;
	currency: string;
	issue_on: string | null;
	received_on: string | null;
	due_on: string;
	scheduled_payment_on: string | null;
	subtotal_cents: number;
	discount_cents: number;
	tax_cents: number;
	total_cents: number;
	paid_cents: number;
	balance_due_cents: number;
	party_snapshot: unknown;
	notes: string | null;
	attachment_document_id: string | null;
	paid_at: string | null;
	voided_at: string | null;
	void_reason: string | null;
}

export interface ApiBillLine {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	version: number;
	bill_id: string;
	product_id: string | null;
	sku_snapshot: string | null;
	description: string;
	quantity: number;
	unit_price_cents: number;
	discount_percent: number;
	tax_rate_percent: number;
	subtotal_cents: number;
	tax_cents: number;
	total_cents: number;
	position: number;
}

export type ApiBillDocument = ApiBill & { lines: ApiBillLine[] };

export interface ApiBillProductLineInput {
	product_id: string;
	quantity: number;
	description?: string;
	unit_price_cents?: number;
	discount_percent?: number;
	tax_rate_percent?: number;
	position?: number;
}

export interface ApiBillFreeTextLineInput {
	product_id?: null;
	description: string;
	quantity: number;
	unit_price_cents: number;
	discount_percent?: number;
	tax_rate_percent?: number;
	position?: number;
}

export type ApiBillLineInput = ApiBillProductLineInput | ApiBillFreeTextLineInput;

interface ApiBillWritableFields {
	currency?: string;
	internal_reference?: string | null;
	issue_on?: string | null;
	received_on?: string | null;
	due_on?: string;
	notes?: string | null;
	attachment_document_id?: string | null;
}

export type ApiBillCreateBody = ApiBillWritableFields & {
	vendor_id: string;
	number: string;
	lines: ApiBillLineInput[];
};

export type ApiBillUpdateBody = ApiBillWritableFields & {
	vendor_id?: string;
	number?: string;
	lines?: ApiBillLineInput[];
};

export interface ApiBillVoidBody {
	void_reason: string;
}

export interface ApiBillListParams {
	limit?: number;
	cursor?: string;
	status?: ApiBillStatus;
	/** Optional vendor filter (vendor Money / AP views). */
	vendor_id?: string;
}

export type ApiTaskPriority = 'p1' | 'p2' | 'p3' | 'p4';
export type ApiTaskStatus = 'open' | 'in_progress' | 'blocked' | 'done' | 'cancelled';
export type ApiTaskSource = 'manual' | 'meeting' | 'email' | 'workflow' | 'agent';
export type ApiTaskEntityType = 'contact' | 'client' | 'lead' | 'project';

export interface ApiTask {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	title: string;
	description: string | null;
	priority: ApiTaskPriority;
	status: ApiTaskStatus;
	assignee_membership_id: string | null;
	assignee_agent_id: string | null;
	due_at: string | null;
	started_at: string | null;
	completed_at: string | null;
	blocked_reason: string | null;
	source: ApiTaskSource;
	entity_type: ApiTaskEntityType | null;
	entity_id: string | null;
	meeting_id: string | null;
	project_card_id: string | null;
	position: number;
	metadata: Record<string, unknown>;
}

export interface ApiTaskListParams {
	limit?: number;
	cursor?: string;
	status?: ApiTaskStatus;
	assignee?: 'me';
	/** Must be sent with `entity_id` (contact | lead | client | project). */
	entity_type?: ApiTaskEntityType;
	/** Must be sent with `entity_type`. */
	entity_id?: string;
	meeting_id?: string;
	project_card_id?: string;
}

export interface ApiTaskCreateBody {
	title: string;
	description?: string | null;
	priority?: ApiTaskPriority;
	status?: ApiTaskStatus;
	assignee_membership_id?: string | null;
	due_at?: string | null;
	entity_type?: ApiTaskEntityType | null;
	entity_id?: string | null;
	source?: ApiTaskSource;
	position?: number;
}

export type ApiTaskUpdateBody = Partial<ApiTaskCreateBody>;

export type ApiNoteColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple' | 'gray';

/** Tiptap/ProseMirror document JSON. Opaque to the API beyond being an object. */
export type ApiNoteDocument = Record<string, unknown>;

/** Full note as returned by GET/POST/PATCH `/api/v1/notes/:id`. */
export interface ApiNote {
	id: string;
	org_id: string;
	owner_membership_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	title: string;
	body: ApiNoteDocument;
	body_text: string;
	color: ApiNoteColor;
	pinned: boolean;
}

/** List rows omit the document and carry a plain-text excerpt instead. */
export type ApiNoteListItem = Omit<ApiNote, 'body' | 'body_text'> & { excerpt: string };

export interface ApiNoteListParams {
	limit?: number;
	cursor?: string;
	/** Full-text search across title and body (websearch syntax). */
	q?: string;
	pinned?: boolean;
}

export interface ApiNoteCreateBody {
	title?: string;
	body?: ApiNoteDocument;
	body_text?: string;
	color?: ApiNoteColor;
	pinned?: boolean;
}

export type ApiNoteUpdateBody = ApiNoteCreateBody;

export type ApiMeetingStatus = 'scheduled' | 'in_progress' | 'completed' | 'cancelled';
export type ApiMeetingTranscriptStatus = 'none' | 'uploaded' | 'processing' | 'ready' | 'failed';
export type ApiMeetingSummaryStatus = 'none' | 'generating' | 'ready' | 'failed';
/** M1 resolvable related types. Dictionary also allows `project` (422 until P1). */
export type ApiMeetingRelatedEntityType = 'client' | 'contact' | 'lead' | 'project';
export type ApiMeetingAttendeeResponseStatus =
	'needs_action' | 'accepted' | 'declined' | 'tentative';

export interface ApiMeetingAttendee {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	meeting_id: string;
	contact_id: string | null;
	membership_id: string | null;
	name: string | null;
	email: string;
	response_status: ApiMeetingAttendeeResponseStatus | null;
	attended: boolean | null;
	organiser: boolean;
}

export interface ApiMeeting {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	title: string;
	status: ApiMeetingStatus;
	starts_at: string;
	ends_at: string;
	timezone: string;
	location: string | null;
	meeting_url: string | null;
	organiser_membership_id: string | null;
	related_entity_type: ApiMeetingRelatedEntityType | null;
	related_entity_id: string | null;
	calendar_provider: string | null;
	external_event_id: string | null;
	transcript_status: ApiMeetingTranscriptStatus;
	summary_status: ApiMeetingSummaryStatus;
	summary: string | null;
	metadata: Record<string, unknown>;
	/** Present when the list/get payload nests attendees. */
	attendees?: ApiMeetingAttendee[];
	/** Optional resolved label from the API host. */
	related_entity_label?: string | null;
}

export type ApiMeetingTranscriptRowStatus = 'uploaded' | 'processing' | 'ready' | 'failed';

export interface ApiMeetingTranscript {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	meeting_id: string;
	document_id: string | null;
	provider: string | null;
	language_code: string | null;
	status: ApiMeetingTranscriptRowStatus;
	plain_text: string | null;
	segments: unknown | null;
	processed_at: string | null;
	error_code: string | null;
}

export type ApiMeetingTaskProposalStatus = 'proposed' | 'accepted' | 'dismissed';

export interface ApiMeetingTaskProposal {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	meeting_id: string;
	title: string;
	description: string | null;
	suggested_assignee_membership_id: string | null;
	suggested_due_at: string | null;
	confidence: number | null;
	status: ApiMeetingTaskProposalStatus;
	accepted_task_id: string | null;
	decided_by: string | null;
	decided_at: string | null;
	/** Optional resolved label from the API host. */
	suggested_assignee_label?: string | null;
}

export type ApiMeetingDocument = ApiMeeting & {
	attendees: ApiMeetingAttendee[];
	/** Nested when present (M2). */
	transcript?: ApiMeetingTranscript | null;
	/** Nested when present (M2). */
	task_proposals?: ApiMeetingTaskProposal[];
};

export interface ApiMeetingTranscriptAttachBody {
	document_id?: string | null;
	plain_text?: string | null;
	status?: ApiMeetingTranscriptRowStatus;
}

export interface ApiMeetingAttendeeInput {
	email: string;
	name?: string | null;
	contact_id?: string | null;
	membership_id?: string | null;
	organiser?: boolean;
}

export interface ApiMeetingListParams {
	limit?: number;
	cursor?: string;
	status?: ApiMeetingStatus;
	upcoming?: boolean;
	/**
	 * Inclusive lower bound on `starts_at` (ISO-8601). Calendar window load.
	 * Cannot be combined with `upcoming=true`.
	 */
	starts_after?: string;
	/**
	 * Inclusive upper bound on `starts_at` (ISO-8601). Calendar window load.
	 * Cannot be combined with `upcoming=true`.
	 */
	starts_before?: string;
	/**
	 * Filter by related entity. Must be sent with `entity_id`.
	 * Edge maps these to `related_entity_*` columns.
	 */
	entity_type?: ApiMeetingRelatedEntityType;
	/** Must be sent with `entity_type`. */
	entity_id?: string;
}

export interface ApiMeetingCreateBody {
	title: string;
	status?: ApiMeetingStatus;
	starts_at: string;
	ends_at: string;
	timezone?: string;
	location?: string | null;
	meeting_url?: string | null;
	related_entity_type?: ApiMeetingRelatedEntityType | null;
	related_entity_id?: string | null;
	attendees?: ApiMeetingAttendeeInput[];
}

export type ApiMeetingUpdateBody = Partial<Omit<ApiMeetingCreateBody, 'attendees'>> & {
	/** Replace-all when present (M1 lock). */
	attendees?: ApiMeetingAttendeeInput[];
};

export type ApiProjectStatus = 'planning' | 'active' | 'blocked' | 'done' | 'archived';

export interface ApiProjectCard {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	project_id: string;
	column_id: string;
	title: string;
	description: string | null;
	assignee_membership_id: string | null;
	task_id: string | null;
	due_at: string | null;
	position: number;
	completed_at: string | null;
}

export interface ApiProjectColumn {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	project_id: string;
	name: string;
	key: string;
	position: number;
	wip_limit: number | null;
	/** Nested on GET project document. */
	cards?: ApiProjectCard[];
}

export interface ApiProject {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	client_id: string | null;
	name: string;
	description: string | null;
	status: ApiProjectStatus;
	owner_membership_id: string | null;
	starts_on: string | null;
	due_on: string | null;
	completed_at: string | null;
	position: number;
	/** Optional resolved client name from the API host. */
	client_label?: string | null;
	/** Nested on GET/POST project document. */
	columns?: ApiProjectColumn[];
}

export type ApiProjectDocument = ApiProject & {
	columns: Array<ApiProjectColumn & { cards: ApiProjectCard[] }>;
};

export interface ApiProjectListParams {
	limit?: number;
	cursor?: string;
	client_id?: string;
	/** Single status or comma-separated list. */
	status?: ApiProjectStatus | string;
}

export interface ApiProjectCreateBody {
	client_id?: string | null;
	name: string;
	description?: string | null;
	status?: ApiProjectStatus;
	owner_membership_id?: string | null;
	starts_on?: string | null;
	due_on?: string | null;
	position?: number;
}

export type ApiProjectUpdateBody = Partial<Omit<ApiProjectCreateBody, 'client_id'>> & {
	client_id?: string | null;
	status?: ApiProjectStatus;
	position?: number;
};

export interface ApiProjectCardCreateBody {
	title: string;
	column_id?: string;
	description?: string | null;
	assignee_membership_id?: string | null;
	due_at?: string | null;
}

export interface ApiProjectCardUpdateBody {
	title?: string;
	description?: string | null;
	assignee_membership_id?: string | null;
	due_at?: string | null;
	column_id?: string;
	position?: number;
	completed_at?: string | null;
}

export interface ApiProjectColumnCreateBody {
	name: string;
	key?: string;
	position?: number;
	wip_limit?: number | null;
}

export type ApiProjectColumnUpdateBody = Partial<{
	name: string;
	position: number;
	wip_limit: number | null;
}>;

export type ApiClientStatus = 'prospect' | 'active' | 'on_hold' | 'inactive' | 'archived';

export type ApiClientContactRole = 'primary' | 'billing' | 'decision_maker' | 'other';

/** Person linked to a client via `client_contacts` (read model). */
export interface ApiClientLinkedContact {
	id: string;
	display_name: string;
	primary_email: string | null;
	role: ApiClientContactRole;
	is_primary: boolean;
}

export interface ApiClient {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	name: string;
	status: ApiClientStatus;
	website_url: string | null;
	industry: string | null;
	primary_email: string | null;
	invoicing_email: string | null;
	phone: string | null;
	tax_identifier: string | null;
	tax_exempt: boolean;
	email_domain?: string | null;
	registration_number: string | null;
	default_currency: string | null;
	payment_terms_days: number | null;
	owner_membership_id: string | null;
	converted_from_lead_id: string | null;
	renewal_on: string | null;
	notes: string | null;
	metadata: Record<string, unknown>;
	/** People linked via `client_contacts` (present on get/list). */
	contacts?: ApiClientLinkedContact[];
}

export interface ApiClientListParams {
	limit?: number;
	cursor?: string;
	tag_id?: string;
}

export interface ApiClientCreateBody {
	name: string;
	status?: ApiClientStatus;
	website_url?: string | null;
	industry?: string | null;
	primary_email?: string | null;
	invoicing_email?: string | null;
	phone?: string | null;
	tax_identifier?: string | null;
	tax_exempt?: boolean;
	email_domain?: string | null;
	registration_number?: string | null;
	default_currency?: string | null;
	payment_terms_days?: number | null;
	owner_membership_id?: string | null;
	renewal_on?: string | null;
	notes?: string | null;
	metadata?: Record<string, unknown>;
}

export type ApiClientUpdateBody = Partial<ApiClientCreateBody>;

export type ApiLeadStage = 'new' | 'qualified' | 'proposal' | 'won' | 'lost';
export type ApiLeadWritableStage = 'new' | 'qualified' | 'proposal' | 'lost';

export interface ApiLead {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	name: string;
	company_name: string | null;
	primary_email: string | null;
	contact_id: string | null;
	client_id: string | null;
	stage: ApiLeadStage;
	value_cents: number | null;
	currency: string;
	probability_percent: number | null;
	source: string | null;
	owner_membership_id: string | null;
	expected_close_on: string | null;
	lost_reason: string | null;
	won_at: string | null;
	lost_at: string | null;
	converted_at: string | null;
	position: number;
	notes: string | null;
	metadata: Record<string, unknown>;
}

export interface ApiLeadCreateBody {
	name: string;
	company_name?: string | null;
	primary_email?: string | null;
	contact_id?: string | null;
	client_id?: string | null;
	stage?: ApiLeadWritableStage;
	value_cents?: number | null;
	currency?: string;
	probability_percent?: number | null;
	source?: string | null;
	owner_membership_id?: string | null;
	expected_close_on?: string | null;
	lost_reason?: string | null;
	position?: number;
	notes?: string | null;
	metadata?: Record<string, unknown>;
}

export type ApiLeadUpdateBody = Partial<ApiLeadCreateBody>;

export interface ApiLeadListParams {
	limit?: number;
	cursor?: string;
	stage?: ApiLeadStage;
	tag_id?: string;
}

export interface ApiLeadConvertBody {
	client_name?: string;
	client_status?: ApiClientStatus;
}

export interface ApiLeadConvertResult {
	lead: ApiLead;
	client: ApiClient;
	idempotent: boolean;
}

export type ApiContactLifecycleStatus = 'active' | 'inactive' | 'archived';

export interface ApiContact {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	first_name: string | null;
	last_name: string | null;
	display_name: string;
	primary_email: string | null;
	primary_phone: string | null;
	job_title: string | null;
	company_name: string | null;
	/** Resolved primary client via `client_contacts` (read model). */
	client_id: string | null;
	/** Role on the filtered client when listing with `client_id`. */
	client_role?: ApiClientContactRole;
	owner_membership_id: string | null;
	lifecycle_status: ApiContactLifecycleStatus;
	source: string | null;
	notes: string | null;
	last_contacted_at: string | null;
	metadata: Record<string, unknown>;
}

export interface ApiContactCreateBody {
	display_name: string;
	first_name?: string | null;
	last_name?: string | null;
	primary_email?: string | null;
	primary_phone?: string | null;
	job_title?: string | null;
	company_name?: string | null;
	/** Primary client link via `client_contacts` (server-maintained relation). */
	client_id?: string | null;
	owner_membership_id?: string | null;
	lifecycle_status?: ApiContactLifecycleStatus;
	source?: string | null;
	notes?: string | null;
	metadata?: Record<string, unknown>;
}

export type ApiContactUpdateBody = Partial<ApiContactCreateBody>;

export interface ApiContactListParams {
	limit?: number;
	cursor?: string;
	lifecycle_status?: ApiContactLifecycleStatus;
	/** Restrict to people linked to this client via `client_contacts`. */
	client_id?: string;
	tag_id?: string;
}

export interface ApiTaxRateListParams {
	limit?: number;
}

/** Entity types that can host a document workspace. */
export type ApiDocumentEntityType =
	'client' | 'contact' | 'lead' | 'organisation' | 'meeting' | 'bill';

export type ApiDocumentCategory =
	'contract' | 'proposal' | 'invoice' | 'receipt' | 'transcript' | 'recording' | 'other';

export type ApiDocumentStatus = 'pending_upload' | 'ready' | 'orphan' | 'failed';

export type ApiDocumentScanStatus = 'pending' | 'clean' | 'infected' | 'failed';

export interface ApiDocumentFolder {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	entity_type: ApiDocumentEntityType;
	entity_id: string;
	parent_id: string | null;
	name: string;
}

export interface ApiDocument {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	name: string;
	category: ApiDocumentCategory;
	notes: string | null;
	bucket: string;
	storage_path: string;
	storage_version: string | null;
	mime_type: string;
	size_bytes: number;
	sha256: string;
	uploaded_by: string | null;
	uploaded_at: string | null;
	scan_status: ApiDocumentScanStatus;
	metadata: Record<string, unknown>;
	status: ApiDocumentStatus;
	upload_expires_at: string | null;
}

export interface ApiDocumentLink {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	document_id: string;
	entity_type: ApiDocumentEntityType;
	entity_id: string;
	folder_id: string | null;
}

export interface ApiDocumentBrowseItem {
	document: ApiDocument;
	link: ApiDocumentLink;
}

export interface ApiDocumentBrowseResult {
	folders: ApiDocumentFolder[];
	documents: ApiDocumentBrowseItem[];
}

export interface ApiDocumentBrowseParams {
	folder_id?: string | null;
}

export interface ApiDocumentFolderCreateBody {
	name: string;
	parent_id?: string | null;
}

export interface ApiDocumentFolderResult {
	folder: ApiDocumentFolder;
}

export interface ApiDocumentFolderPatchBody {
	name?: string;
	parent_id?: string | null;
}

export interface ApiDocumentUploadIntentBody {
	name: string;
	category: ApiDocumentCategory;
	mime_type: string;
	size_bytes: number;
	sha256: string;
	folder_id?: string | null;
}

export interface ApiDocumentSignedUpload {
	signed_url: string;
	token: string;
	path: string;
	expires_in: number;
}

export interface ApiDocumentUploadIntentResult {
	document: ApiDocument;
	link: ApiDocumentLink;
	upload: ApiDocumentSignedUpload;
}

export interface ApiDocumentFinalizeBody {
	expected_size_bytes?: number | null;
	expected_sha256?: string | null;
}

export interface ApiDocumentResult {
	document: ApiDocument;
}

export interface ApiDocumentLinkResult {
	link: ApiDocumentLink;
}

export interface ApiDocumentDownloadResult {
	document_id: string;
	signed_url: string;
	expires_in: number;
	mime_type: string;
	name: string;
}

export interface ApiDocumentRenameBody {
	name: string;
}

export interface ApiDocumentMoveBody {
	entity_type: ApiDocumentEntityType;
	entity_id: string;
	folder_id?: string | null;
}

/**
 * Active org directory — `GET /api/v1/me/org-members`.
 * Excludes billing; used for @mentions and task assignees.
 */
export type ApiOrgMemberRole = 'owner' | 'admin' | 'member' | 'readonly';

export interface ApiOrgMember {
	membership_id: string;
	user_id: string;
	display_name: string;
	role: ApiOrgMemberRole;
	job_title: string | null;
}

export type ApiDashboardAgingBucket = 'current' | '1_30' | '31_60' | '61_90' | '90_plus';

export interface ApiDashboardKpis {
	outstanding_cents: number;
	overdue_cents: number;
	open_invoice_count: number;
	overdue_invoice_count: number;
	cash_collected_30d_cents: number;
	cash_collected_prior_30d_cents: number;
	booked_30d_cents: number;
	booked_prior_30d_cents: number;
}

export interface ApiDashboardAgingRow {
	bucket: ApiDashboardAgingBucket;
	cents: number;
	count: number;
}

export interface ApiDashboardMonthlyRow {
	month: string;
	cash_cents: number;
	booked_cents: number;
}

export interface ApiDashboardQuotePipelineRow {
	status: 'draft' | 'sent' | 'accepted' | 'rejected';
	count: number;
	total_cents: number;
}

export interface ApiDashboardChaseItem {
	id: string;
	number: string;
	client_name: string;
	amount_cents: number;
	days: number;
}

export interface ApiDashboardChase {
	overdue_invoices: ApiDashboardChaseItem[];
	due_soon_invoices: ApiDashboardChaseItem[];
	awaiting_quotes: ApiDashboardChaseItem[];
	expiring_quotes: ApiDashboardChaseItem[];
}

/** `GET /api/v1/dashboard/summary` — org money KPIs and chase lists. */
export interface ApiDashboardSummary {
	currency: string;
	as_of: string;
	kpis: ApiDashboardKpis;
	aging: ApiDashboardAgingRow[];
	monthly: ApiDashboardMonthlyRow[];
	quote_pipeline: ApiDashboardQuotePipelineRow[];
	chase: ApiDashboardChase;
	other_currency_doc_count: number;
}

export type ApiOrganisationAccessRole = 'admin' | 'member' | 'billing' | 'readonly';

export interface ApiOrganisationInvitation {
	id: string;
	org_id: string;
	email: string;
	role: ApiOrganisationAccessRole;
	invited_by: string;
	expires_at: string;
	accepted_at: string | null;
	accepted_by: string | null;
	revoked_at: string | null;
	revoked_by: string | null;
	created_at: string;
	updated_at: string;
}

export interface ApiOrganisationInvitationCreateBody {
	email: string;
	role: ApiOrganisationAccessRole;
	expires_at?: string;
}

export interface ApiOrganisationInvitationAcceptBody {
	token: string;
}

export interface ApiOrganisationInvitationAcceptResult {
	organisation_id: string;
	membership_id: string;
	role: ApiOrganisationAccessRole;
	status: 'active';
	joined_at: string;
}

export interface ApiOrganisationManagedMember {
	id: string;
	org_id: string;
	user_id: string;
	display_name: string;
	email: string;
	role: MembershipRole;
	status: 'active' | 'suspended';
	job_title: string | null;
	joined_at: string;
	suspended_at: string | null;
	created_at: string;
	updated_at: string;
}

export interface ApiOrganisationMemberPatch {
	role?: ApiOrganisationAccessRole;
	status?: 'active' | 'suspended';
}

export interface ApiOrganisationOwnershipTransferResult {
	previous_owner_membership_id: string;
	owner_membership_id: string;
	owner_user_id: string;
}

/**
 * Personal notifications (bell) — Notif-BE `/api/v1/me/notifications*`.
 * Kinds: `email.received`, `timeline.mention`, `assistant.job_completed`,
 * `assistant.job_failed`, `assistant.email_sent`.
 */
export type ApiNotificationKind =
	| 'email.received'
	| 'timeline.mention'
	| 'assistant.job_completed'
	| 'assistant.job_failed'
	| 'assistant.email_sent'
	| (string & {});
export type ApiNotificationSourceType =
	'email_message' | 'timeline_event' | 'assistant_job_run' | 'agent_email_run' | (string & {});

export interface ApiUserNotification {
	id: string;
	org_id: string;
	recipient_membership_id?: string;
	kind: ApiNotificationKind;
	title: string;
	body: string | null;
	source_type: ApiNotificationSourceType;
	source_id: string;
	/** Deep-link metadata (e.g. timeline.mention → entity_type / entity_id). */
	payload?: Record<string, unknown>;
	read_at: string | null;
	created_at: string;
}

export interface ApiNotificationListParams {
	limit?: number;
	cursor?: string;
}

export interface ApiNotificationUnreadCount {
	count: number;
}

export interface ApiNotificationMarkReadBody {
	read: true;
}

/**
 * Personal calendar connection for the current membership — secrets never returned.
 * Google & Microsoft 365: OAuth start/callback. CalDAV: mailbox-shaped PUT + optional POST …/test.
 */
export type ApiCalendarProvider = 'google' | 'microsoft' | 'caldav';

export type ApiCalendarConnectionStatus =
	'disconnected' | 'pending' | 'active' | 'disabled' | 'error' | string;

export interface ApiCalendarConnectionConfig {
	/** Connected account email / CalDAV username when known. */
	account_email?: string | null;
	/** Remote calendar id (Google default primary; CalDAV default default). */
	calendar_id?: string | null;
	/** CalDAV collection URL (never includes password). */
	caldav_url?: string | null;
	/** CalDAV username when returned in config (often mirrors account_email). */
	username?: string | null;
}

export interface ApiCalendarConnection {
	provider: ApiCalendarProvider | null;
	status: ApiCalendarConnectionStatus;
	credentials_configured: boolean;
	config: ApiCalendarConnectionConfig | Record<string, unknown> | null;
	/** Top-level duplicate of config.account_email from Cal-Sync-BE. */
	account_email?: string | null;
	calendar_id?: string | null;
	/** Present when provider is caldav — never includes password. */
	caldav_url?: string | null;
	last_error_code?: string | null;
	last_sync_at?: string | null;
}

/** `PUT /api/v1/me/calendar` — CalDAV credential connect (password omit = keep). */
export interface ApiCalendarCaldavPutBody {
	provider: 'caldav';
	caldav_url: string;
	username: string;
	password?: string;
	calendar_id?: string | null;
}

/** `POST /api/v1/me/calendar/test` — CalDAV PROPFIND probe. */
export interface ApiCalendarTestResult {
	ok: boolean;
	error_code?: string | null;
	message?: string | null;
}

/** `GET /api/v1/me/calendar/oauth/start` — FE redirects to `url` (Cal-Sync-BE). */
export interface ApiCalendarOAuthStart {
	url: string;
	state: string;
}

/** Personal IMAP/SMTP mailbox for the current membership — secrets never returned. */
export interface ApiMailboxAccount {
	id: string;
	email_address: string;
	username: string;
	from_name: string | null;
	imap_host: string;
	imap_port: number;
	imap_security: 'tls' | 'starttls' | 'none';
	smtp_host: string;
	smtp_port: number;
	smtp_security: 'tls' | 'starttls' | 'none';
	credentials_configured: boolean;
	status: 'disconnected' | 'configured' | 'ok' | 'error' | 'auth_failed';
	auth_mode?: 'password' | 'oauth';
	oauth_provider?: 'microsoft' | 'google' | null;
	last_checked_at: string | null;
	last_error_code: string | null;
	sync_interval_minutes: number;
	sync_catchup_complete?: boolean;
	sync_high_uid?: number | null;
	sync_low_uid?: number | null;
}

export type ApiMailboxOAuthProvider = 'microsoft' | 'google';

export interface ApiMailboxOAuthStart {
	url: string;
	state: string;
	provider: ApiMailboxOAuthProvider;
}

export interface ApiMailboxPutBody {
	email_address: string;
	username: string;
	/** Omit or empty to keep the existing secret. */
	password?: string;
	from_name?: string | null;
	imap_host: string;
	imap_port: number;
	imap_security: 'tls' | 'starttls' | 'none';
	smtp_host: string;
	smtp_port: number;
	smtp_security: 'tls' | 'starttls' | 'none';
}

export interface ApiMailboxSyncIntervalPatchBody {
	sync_interval_minutes: number;
}

export type ApiMailboxSyncIntervalPatchResult = ApiMailboxAccount;

export interface ApiMailboxTestResult {
	ok: boolean;
	error_code?: string | null;
	message?: string | null;
	imap?: {
		ok: boolean;
		error_code?: string | null;
		message?: string | null;
	};
	smtp?: {
		ok: boolean;
		error_code?: string | null;
		message?: string | null;
	};
}

export interface ApiOrgInvoiceEmailAccount {
	id: string;
	org_id: string;
	from_address: string;
	from_name: string | null;
	reply_to: string | null;
	smtp_host: string;
	smtp_port: number;
	smtp_security: 'tls' | 'starttls' | 'none';
	username: string;
	status: 'pending' | 'active' | 'error' | 'disabled';
	subject_template: string;
	body_template: string;
	copy_enabled?: boolean;
	copy_recipients?: string[];
	copy_subject_template?: string;
	copy_body_template?: string;
	credentials_configured: boolean;
	credentials_updated_at: string | null;
	last_tested_at: string | null;
	last_error_code: string | null;
	last_error_message: string | null;
	version: number;
	created_at?: string;
	updated_at?: string;
}

export interface ApiOrgInvoiceEmailPutBody {
	from_address: string;
	from_name?: string | null;
	reply_to?: string | null;
	smtp_host: string;
	smtp_port: number;
	smtp_security: 'tls' | 'starttls' | 'none';
	username: string;
	/** Omit or empty to keep the existing secret. */
	password?: string | null;
	subject_template?: string | null;
	body_template?: string | null;
	copy_enabled?: boolean;
	copy_recipients?: string[];
	copy_subject_template?: string | null;
	copy_body_template?: string | null;
}

export interface ApiOrgInvoiceEmailTestResult {
	ok: boolean;
	error_code?: string | null;
	message?: string | null;
}

export interface ApiOrgAgentEmailAccount {
	id: string;
	org_id: string;
	email_address: string;
	display_name: string | null;
	reply_to: string | null;
	auth_mode?: 'password' | 'oauth';
	oauth_provider?: 'microsoft' | 'google' | null;
	smtp_host: string;
	smtp_port: number;
	smtp_security: 'tls' | 'starttls' | 'none';
	smtp_username: string;
	smtp_credentials_configured: boolean;
	inbound_enabled: boolean;
	imap_host: string | null;
	imap_port: number | null;
	imap_security: 'tls' | 'starttls' | 'none';
	imap_username: string | null;
	imap_credentials_configured: boolean;
	imap_has_separate_password: boolean;
	sync_interval_minutes: number;
	inbound_instructions: string | null;
	status: 'pending' | 'active' | 'error' | 'disabled';
	last_tested_at: string | null;
	last_error_code: string | null;
	last_error_message: string | null;
	credentials_updated_at: string | null;
	last_synced_at: string | null;
	last_sync_error_code: string | null;
	last_sync_error_message: string | null;
	version: number;
	created_at?: string;
	updated_at?: string;
}

export interface ApiOrgAgentEmailPutBody {
	email_address: string;
	display_name?: string | null;
	reply_to?: string | null;
	smtp_host: string;
	smtp_port: number;
	smtp_security: 'tls' | 'starttls' | 'none';
	smtp_username: string;
	smtp_password?: string | null;
	inbound_enabled: boolean;
	imap_host?: string | null;
	imap_port?: number | null;
	imap_security?: 'tls' | 'starttls' | 'none';
	imap_username?: string | null;
	imap_password?: string | null;
	sync_interval_minutes?: number;
	inbound_instructions?: string | null;
}

export interface ApiOrgAgentEmailTestResult {
	ok: boolean;
	smtp_ok: boolean;
	imap_ok: boolean | null;
	error_code: string | null;
	message: string;
	account?: ApiOrgAgentEmailAccount;
}

export interface ApiOrgAgentEmailSyncResult {
	pending_review: number;
	claimed: boolean;
	scanned: number;
	replied: number;
	ignored: number;
	failed: number;
	error_code: string | null;
	error_message: string | null;
}

export interface AgentInboxSummary {
	id: string;
	subject: string | null;
	sender_email: string;
	created_at: string;
	status: 'pending_review' | 'denied' | 'sending' | 'delivery_unknown' | 'replied';
	reviewed_at: string | null;
	reviewer_name: string | null;
}

export interface AgentInboxMessage extends AgentInboxSummary {
	recipient_emails: string[];
	inbox_body: string | null;
	inbox_truncated: boolean;
	reply_text: string | null;
	review_version: number;
	error_message: string | null;
}

export type AgentInboxAction = 'recover' | 'draft' | 'save' | 'approve' | 'deny';
export type AgentInboxPage = { messages: AgentInboxSummary[]; total: number };

export interface ApiOrgAgentEmailRun {
	id: string;
	org_id: string;
	account_id: string;
	direction: 'inbound' | 'outbound';
	sender_email: string | null;
	recipient_emails: string[];
	matched_membership_id: string | null;
	matched_role: string | null;
	subject: string | null;
	status:
		| 'processing'
		| 'replied'
		| 'sent'
		| 'ignored'
		| 'failed'
		| 'pending_review'
		| 'denied'
		| 'sending'
		| 'delivery_unknown';
	ignore_reason: string | null;
	tool_calls_used: string[];
	blocked_tools: string[];
	assistant_thread_id: string | null;
	error_message: string | null;
	created_at: string;
	completed_at: string | null;
}

/** Result of `POST /api/v1/me/mailbox/sync`. */
export interface ApiMailboxSyncResult {
	ok: boolean;
	ingested: number;
	error_code: string | null;
	/** Present on failure — short safe copy from the API (no secrets). */
	message?: string | null;
	/** Present on failure — pipeline step (connect/login/select/search/fetch/…). */
	step?: string | null;
	catchup_complete?: boolean;
	sync_high_uid?: number | null;
	sync_low_uid?: number | null;
}

export type ApiAiProvider = 'openai' | 'anthropic' | 'google' | 'openrouter';

export interface ApiAiIntegration {
	provider: ApiAiProvider;
	credentials_configured: boolean;
	/** Wire status from `integrations.status` — FE maps `active` → connected. */
	status: 'disconnected' | 'connected' | 'pending' | 'active' | 'error' | 'disabled' | string;
	/** Org-selected model id for this provider (from config.model). */
	selected_model?: string | null;
	last_verified_at?: string | null;
	last_error_code: string | null;
}

export interface ApiAiIntegrationConnectBody {
	api_key: string;
}

export interface ApiAiModelOption {
	id: string;
	label: string;
}

export interface ApiAiModelsBundle {
	provider: ApiAiProvider;
	selected_model: string | null;
	models: ApiAiModelOption[];
}

export interface ApiAiModelUpdateBody {
	model: string;
}

export type ApiAiPromptKey =
	'email_reply' | 'meeting_summary' | 'meeting_task_proposals' | 'invoice_chase' | 'email_compose';

export type ApiAiPromptsMap = Record<ApiAiPromptKey, string>;

export interface ApiAiPrompts {
	version: number;
	/** Only keys the org has overridden (empty string clears on PUT). */
	overrides: Partial<ApiAiPromptsMap>;
	defaults: ApiAiPromptsMap;
	effective: ApiAiPromptsMap;
}

export type ApiAiPromptsUpdateBody = Partial<Record<ApiAiPromptKey, string | null>>;

/**
 * Org API key row from `GET /api/v1/api-keys` (MCP-Keys-BE).
 * Secret is never listed — only returned once on create.
 */
export interface ApiOrgApiKey {
	id: string;
	org_id: string;
	name: string;
	prefix: string;
	role: MembershipRole;
	scopes: string[];
	expires_at: string | null;
	last_used_at: string | null;
	revoked_at: string | null;
	created_at: string;
	created_by: string | null;
}

export interface ApiOrgApiKeyCreateBody {
	name: string;
	role?: MembershipRole;
	expires_at?: string | null;
}

/** Create response includes reveal-once `secret` (`crm_key_` + 32 hex). */
export type ApiOrgApiKeyCreateResult = ApiOrgApiKey & { secret: string };

export type ApiEntityEmailType = 'contact' | 'lead' | 'client';

export interface ApiEmailMessage {
	id: string;
	direction: 'inbound' | 'outbound';
	from_address: string;
	from_name?: string | null;
	to_addresses?: string[] | unknown;
	subject: string;
	preview_text?: string | null;
	body_text?: string | null;
	body_html?: string | null;
	attachments?: Array<{
		filename: string;
		content_type: string;
		size?: number;
		content_id?: string | null;
		inline?: boolean;
	}> | null;
	received_at?: string | null;
	sent_at?: string | null;
	link_reason?: 'address_match' | 'timeline_share' | 'domain_match' | null;
	unread?: boolean;
	/** Present on personal inbox rows from `list_my_email_messages`. */
	status?: string | null;
	is_owner?: boolean;
	mailbox_account_id?: string | null;
}

export type ApiEmailTemplateCategory =
	'transactional' | 'campaign' | 'chase' | 'onboarding' | 'other';

export type ApiEmailTemplateStatus = 'draft' | 'active' | 'archived';

export interface ApiEmailTemplate {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	name: string;
	subject: string;
	body_text: string | null;
	body_html: string | null;
	category: ApiEmailTemplateCategory;
	status: ApiEmailTemplateStatus;
	merge_schema: unknown[];
}

export interface ApiEmailTemplateCreateBody {
	name: string;
	subject: string;
	body_text?: string | null;
	body_html?: string | null;
	category: ApiEmailTemplateCategory;
	status?: ApiEmailTemplateStatus;
	merge_schema?: unknown[];
}

export type ApiEmailTemplateUpdateBody = Partial<ApiEmailTemplateCreateBody>;

export interface ApiEmailTemplateListParams {
	limit?: number;
	status?: ApiEmailTemplateStatus;
	category?: ApiEmailTemplateCategory;
}

export interface ApiTag {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	name: string;
	color: string | null;
}

export interface ApiTagCreateBody {
	name: string;
	color?: string | null;
}

export type ApiTagUpdateBody = Partial<ApiTagCreateBody>;

export interface ApiTagListParams {
	limit?: number;
}

/** Tag row returned from entity tag list/replace endpoints. */
export interface ApiEntityTag {
	id: string;
	name: string;
	color: string | null;
	version: number;
}

export interface ApiOrgMailbox {
	id: string;
	org_id: string;
	membership_id: string;
	email_address: string;
	from_name: string | null;
	status: string;
	member_display_name: string | null;
	created_at: string;
	updated_at: string;
}

export type ApiCampaignStatus =
	'draft' | 'scheduled' | 'sending' | 'completed' | 'cancelled' | 'failed';

export interface ApiCampaignRecipientCounts {
	pending: number;
	sent: number;
	skipped: number;
	failed: number;
	total: number;
}

export interface ApiCampaign {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	name: string;
	status: ApiCampaignStatus;
	template_id: string | null;
	mailbox_id: string | null;
	scheduled_at: string | null;
	started_at: string | null;
	completed_at: string | null;
	last_error: string | null;
	last_worker_at?: string | null;
	next_attempt_at?: string | null;
	tag_ids: string[];
	entity_types: Array<'lead' | 'contact' | 'client'>;
	recipient_counts: ApiCampaignRecipientCounts;
	quota_remaining: number | null;
}

export interface ApiCampaignEvent {
	id: string;
	created_at: string;
	level: 'info' | 'warning' | 'error';
	message: string;
}

export interface ApiCampaignCreateBody {
	name: string;
	template_id?: string | null;
	mailbox_id?: string | null;
	scheduled_at?: string | null;
	tag_ids?: string[];
	entity_types?: Array<'lead' | 'contact' | 'client'>;
}

export type ApiCampaignUpdateBody = Partial<ApiCampaignCreateBody>;

export interface ApiCampaignListParams {
	limit?: number;
	status?: ApiCampaignStatus;
}

export interface ApiCampaignAudiencePreviewSample {
	entity_type: string;
	entity_id: string;
	to_email: string | null;
	to_name: string | null;
}

export interface ApiCampaignAudiencePreview {
	total: number;
	sendable: number;
	skipped: number;
	capped: boolean;
	sample: ApiCampaignAudiencePreviewSample[];
	skipped_sample: Array<ApiCampaignAudiencePreviewSample & { skip_reason?: string | null }>;
}

export interface ApiCampaignRecipient {
	id: string;
	org_id: string;
	campaign_id: string;
	created_at: string;
	updated_at: string;
	entity_type: string;
	entity_id: string;
	to_email: string | null;
	to_name: string | null;
	status: string;
	error: string | null;
	sent_at: string | null;
	email_message_id: string | null;
}

export interface ApiPlaybook {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	name: string;
	description: string | null;
	graph_json: Record<string, unknown>;
	is_active: boolean;
}

export interface ApiPlaybookCreateBody {
	name: string;
	description?: string | null;
	graph_json?: Record<string, unknown>;
	is_active?: boolean;
}

export type ApiPlaybookUpdateBody = Partial<ApiPlaybookCreateBody>;

export interface ApiPlaybookListParams {
	limit?: number;
	is_active?: boolean;
}

export type ApiPlaybookRunStatus =
	'scheduled' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled' | 'skipped_busy';

export interface ApiPlaybookRun {
	id: string;
	org_id: string;
	playbook_id: string;
	created_at: string;
	updated_at: string;
	status: ApiPlaybookRunStatus;
	trigger_kind: string;
	trigger_payload: Record<string, unknown>;
	root_entity_type: string | null;
	root_entity_id: string | null;
	current_node_id: string | null;
	next_action_at: string | null;
	playbook_version: number;
	last_error: string | null;
}

export interface ApiPlaybookRunCreateBody {
	root_entity_type?: string | null;
	root_entity_id?: string | null;
	trigger_payload?: Record<string, unknown>;
}

export interface ApiMyEmailMessageListParams {
	limit?: number;
}

/** Body for `POST /api/v1/email-messages/{id}/share` (Wave B BE contract). */
export interface ApiEmailMessageShareBody {
	entity_type: ApiEntityEmailType;
	entity_id: string;
}

export interface ApiEmailMessageShareResult {
	message_id: string;
	link_reason: 'timeline_share';
	timeline_event_id?: string | null;
	body_text?: string | null;
	subject?: string | null;
}

/** Body for `POST /api/v1/email-messages/{id}/reply` (SMTP outbound v1). */
export interface ApiEmailMessageReplyBody {
	body_text: string;
	body_html?: string | null;
}

/** Body for `POST /api/v1/{contacts|leads|clients}/{id}/email-messages`. */
export interface ApiEmailMessageComposeBody {
	to?: string;
	subject: string;
	body_text: string;
	body_html?: string | null;
	/** Owner/admin only: permits a recipient other than the entity primary email. */
	allow_external_recipients?: boolean;
}

/** Entity types supported by `GET/POST …/timeline-events`. */
export type ApiTimelineEntityType = 'contact' | 'lead' | 'client' | 'quote' | 'invoice' | 'bill';

export type ApiTimelineEventKind =
	'note' | 'email' | 'call' | 'payment' | 'document' | 'status' | 'meeting' | 'task' | 'conversion';

export type ApiTimelineActorType = 'user' | 'agent' | 'system' | 'integration' | 'api_key';

/** Row from `GET/POST/PATCH …/timeline-events` (dictionary §9.1). */
export interface ApiTimelineEvent {
	id: string;
	org_id: string;
	entity_type: ApiTimelineEntityType;
	entity_id: string;
	/** Known kinds plus forward-compatible strings from the API. */
	kind: ApiTimelineEventKind | (string & {});
	title: string;
	body: string | null;
	actor_type: ApiTimelineActorType | (string & {});
	actor_id: string | null;
	source_type: string | null;
	source_id: string | null;
	payload: Record<string, unknown>;
	occurred_at: string;
	created_at: string;
	updated_at?: string | null;
	updated_by_type?: ApiTimelineActorType | (string & {}) | null;
	updated_by_id?: string | null;
	version?: number;
}

/** Body for `POST /api/v1/entities/{type}/{id}/timeline-events`. Default `kind=note`; rejects `conversion`. */
export interface ApiTimelineEventCreateBody {
	title: string;
	body?: string | null;
	kind?: Exclude<ApiTimelineEventKind, 'conversion'>;
	/** Render metadata (e.g. accent, icon) and Mentions-BE fan-out. */
	payload?: Record<string, unknown>;
}

/** Body for `PATCH /api/v1/timeline-events/{id}`. */
export interface ApiTimelineEventUpdateBody {
	title?: string;
	body?: string | null;
	kind?: Exclude<ApiTimelineEventKind, 'conversion'>;
	payload?: Record<string, unknown>;
}

export interface ApiTimelineEventListParams {
	limit?: number;
	cursor?: string;
}

/** Row from `GET /api/v1/audit-events` (Owner/Admin only). */
export interface ApiAuditEvent {
	id: string;
	org_id: string | null;
	actor_type: 'user' | 'agent' | 'api_key' | 'system' | string;
	actor_id: string | null;
	action: string;
	resource_type: string;
	resource_id: string | null;
	request_id: string | null;
	ip_address: string | null;
	user_agent: string | null;
	before_data: Record<string, unknown> | null;
	after_data: Record<string, unknown> | null;
	metadata: Record<string, unknown>;
	created_at: string;
}

export interface ApiAuditEventListParams {
	limit?: number;
	cursor?: string;
	/** Inclusive lower bound on created_at (ISO-8601). */
	from?: string;
	/** Inclusive upper bound on created_at (ISO-8601). */
	to?: string;
	/** Exact action machine code (e.g. org.name_changed). */
	action?: string;
	/** Action namespace prefix (e.g. org → org.*). */
	category?: string;
	actor_id?: string;
}

export interface ApiAiSuggestionGenerateBody {
	email_message_id: string;
	/** BE field name — warm | neutral | firm. */
	variant?: 'warm' | 'neutral' | 'firm' | string;
}

export interface ApiAiInvoiceChaseGenerateBody {
	invoice_id: string;
	/** polite | firm (injected as TONE at generate time). */
	variant?: 'polite' | 'firm' | string;
}

export interface ApiAiComposeGenerateBody {
	entity_type: ApiEntityEmailType;
	entity_id: string;
	/** warm | neutral | firm. */
	variant?: 'warm' | 'neutral' | 'firm' | string;
	subject?: string;
}

export interface ApiAiSuggestion {
	id: string;
	status: 'generating' | 'ready' | 'used' | 'discarded' | string;
	/** BE returns `output_text`; keep optional alias for older fixtures. */
	output_text?: string;
	suggestion_text?: string;
	variant?: string | null;
	kind?: string;
	prompt_version?: string | null;
}

export type ApiRecurringInvoiceStatus = 'draft' | 'active' | 'paused' | 'completed' | 'cancelled';

export type ApiRecurringInvoiceFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';

export type ApiRecurringInvoiceMonthEndPolicy = 'clamp' | 'last_day' | 'skip';

export type ApiRecurringInvoiceDeliveryMode = 'draft' | 'auto_send';

export type ApiRecurringInvoicePricingMode = 'fixed' | 'catalog_at_generation';

export type ApiRecurringInvoiceCatchUpPolicy = 'skip' | 'latest' | 'all';

export type ApiRecurringInvoiceRunStatus =
	| 'pending'
	| 'processing'
	| 'generated'
	| 'delivery_pending'
	| 'sent'
	| 'skipped'
	| 'generation_failed'
	| 'delivery_failed'
	| 'delivery_unknown';

export type ApiRecurringInvoiceRunTrigger = 'scheduled' | 'manual' | 'catch_up';

export interface ApiRecurringInvoiceSchedule {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	deleted_at: string | null;
	version: number;
	name: string;
	client_id: string;
	contact_id: string | null;
	owner_membership_id: string | null;
	status: ApiRecurringInvoiceStatus;
	currency: string;
	frequency: ApiRecurringInvoiceFrequency;
	interval_count: number;
	anchor_on: string;
	rule_version: number;
	weekdays: number[] | null;
	day_of_month: number | null;
	month_of_year: number | null;
	month_end_policy: ApiRecurringInvoiceMonthEndPolicy;
	timezone: string;
	local_run_time: string;
	start_on: string;
	end_on: string | null;
	max_occurrences: number | null;
	scheduled_occurrence_count: number;
	next_run_at: string | null;
	last_run_at: string | null;
	due_days: number;
	delivery_mode: ApiRecurringInvoiceDeliveryMode;
	pricing_mode: ApiRecurringInvoicePricingMode;
	catch_up_policy: ApiRecurringInvoiceCatchUpPolicy;
	max_catch_up_runs: number;
	purchase_order_number: string | null;
	payment_terms: string | null;
	notes: string | null;
	internal_notes: string | null;
	activated_at: string | null;
	paused_at: string | null;
	completed_at: string | null;
	cancelled_at: string | null;
	cancelled_by: string | null;
	/** Optional projection fields from GET/detail responses. */
	next_issue_on?: string | null;
	next_due_on?: string | null;
	estimated_total_cents?: number | null;
	client_name?: string | null;
}

export interface ApiRecurringInvoiceLine {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	version: number;
	schedule_id: string;
	product_id: string | null;
	sku_snapshot: string | null;
	description_template: string;
	quantity: number;
	unit_price_cents: number;
	discount_percent: number;
	tax_rate_percent: number;
	position: number;
	active: boolean;
}

export type ApiRecurringInvoiceDocument = ApiRecurringInvoiceSchedule & {
	lines: ApiRecurringInvoiceLine[];
	recipients?: ApiDocumentRecipient[];
};

export interface ApiRecurringInvoiceLineInput {
	product_id?: string | null;
	description_template: string;
	quantity: number | string;
	unit_price_cents: number;
	discount_percent?: number | string;
	tax_rate_percent?: number | string;
	position?: number;
}

interface ApiRecurringInvoiceWritableFields {
	name?: string;
	client_id?: string;
	contact_id?: string | null;
	recipients?: ApiDocumentRecipientInput[];
	currency?: string;
	frequency?: ApiRecurringInvoiceFrequency;
	interval_count?: number;
	anchor_on?: string;
	weekdays?: number[] | null;
	day_of_month?: number | null;
	month_of_year?: number | null;
	month_end_policy?: ApiRecurringInvoiceMonthEndPolicy;
	timezone?: string;
	local_run_time?: string;
	start_on?: string;
	end_on?: string | null;
	max_occurrences?: number | null;
	due_days?: number;
	delivery_mode?: ApiRecurringInvoiceDeliveryMode;
	pricing_mode?: ApiRecurringInvoicePricingMode;
	catch_up_policy?: ApiRecurringInvoiceCatchUpPolicy;
	max_catch_up_runs?: number;
	purchase_order_number?: string | null;
	payment_terms?: string | null;
	notes?: string | null;
	internal_notes?: string | null;
}

export type ApiRecurringInvoiceCreateBody = ApiRecurringInvoiceWritableFields & {
	name: string;
	client_id: string;
	currency: string;
	frequency: ApiRecurringInvoiceFrequency;
	interval_count: number;
	anchor_on: string;
	month_end_policy: ApiRecurringInvoiceMonthEndPolicy;
	timezone: string;
	local_run_time: string;
	start_on: string;
	due_days: number;
	delivery_mode: ApiRecurringInvoiceDeliveryMode;
	pricing_mode: ApiRecurringInvoicePricingMode;
	catch_up_policy: ApiRecurringInvoiceCatchUpPolicy;
	max_catch_up_runs: number;
	lines: ApiRecurringInvoiceLineInput[];
};

export type ApiRecurringInvoiceUpdateBody = ApiRecurringInvoiceWritableFields & {
	lines?: ApiRecurringInvoiceLineInput[];
};

export type ApiRecurringInvoicePreviewBody = ApiRecurringInvoiceCreateBody;

export interface ApiRecurringInvoicePreviewResult {
	next_run_at?: string | null;
	next_issue_on?: string | null;
	next_due_on?: string | null;
	projected_dates?: string[];
	estimated_total_cents?: number | null;
	currency?: string;
}

export interface ApiRecurringInvoiceRun {
	id: string;
	org_id: string;
	schedule_id: string;
	occurrence_sequence: number | null;
	occurrence_key: string;
	scheduled_for: string;
	occurrence_local_date: string;
	occurrence_timezone: string;
	schedule_version: number;
	period_start: string;
	period_end: string;
	trigger: ApiRecurringInvoiceRunTrigger;
	status: ApiRecurringInvoiceRunStatus;
	attempt_count: number;
	available_at: string;
	generated_at: string | null;
	sent_at: string | null;
	error_code: string | null;
	error_message: string | null;
	invoice_id?: string | null;
	invoice_number?: string | null;
	created_at: string;
	updated_at: string;
}

export type ApiRecurringInvoiceRunDocument = ApiRecurringInvoiceRun & {
	invoice_id?: string | null;
	invoice_number?: string | null;
};

/** `POST .../run-now` body — invoice is linked via `invoices.recurring_run_id`, not on the run row. */
export interface ApiRecurringInvoiceRunNowResult {
	run: ApiRecurringInvoiceRun;
	invoice: ApiInvoice;
	lines?: ApiInvoiceLine[];
	schedule: ApiRecurringInvoiceSchedule;
}

export interface ApiRecurringInvoiceListParams {
	limit?: number;
	cursor?: string;
	status?: ApiRecurringInvoiceStatus;
}

export interface ApiRecurringInvoiceRunListParams {
	limit?: number;
	cursor?: string;
}

// --- Payments ---

export type ApiPaymentDirection = 'inbound' | 'outbound';
export type ApiPaymentMethod = 'bank' | 'card' | 'cash' | 'stripe' | 'other';
export type ApiPaymentStatus =
	| 'pending'
	| 'completed'
	| 'unallocated'
	| 'part_allocated'
	| 'allocated'
	| 'refunded'
	| 'reversed'
	| 'failed';

export interface ApiPayment {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	version: number;
	direction: ApiPaymentDirection;
	client_id: string | null;
	vendor_id: string | null;
	amount_cents: number;
	currency: string;
	method: ApiPaymentMethod;
	status: ApiPaymentStatus;
	occurred_on: string;
	reference: string | null;
	provider: string | null;
	provider_payment_id: string | null;
	notes: string | null;
	reverses_payment_id: string | null;
	completed_at: string | null;
	metadata: unknown;
	/** Present when list/get joins active allocation totals. */
	allocated_cents?: number;
	/** Active allocations returned when include_invoice_allocations is requested. */
	invoice_allocations?: { invoice_id: string; amount_cents: number }[];
}

export interface ApiPaymentAllocation {
	id: string;
	org_id: string;
	created_at: string;
	updated_at: string;
	created_by: string | null;
	updated_by: string | null;
	version: number;
	payment_id: string;
	invoice_id: string | null;
	bill_id: string | null;
	amount_cents: number;
	allocated_at: string;
	reversed_at: string | null;
	reversal_reason: string | null;
	/** Optional join labels when BE includes them. */
	invoice_number?: string | null;
	bill_number?: string | null;
}

export type ApiPaymentDocument = ApiPayment & {
	allocations: ApiPaymentAllocation[];
	/** Present on reverse responses when BE returns the reversing ledger row. */
	reversing_payment?: ApiPayment;
};

export interface ApiPaymentAllocationInput {
	invoice_id?: string;
	bill_id?: string;
	amount_cents: number;
}

export interface ApiPaymentCreateBody {
	direction: ApiPaymentDirection;
	client_id?: string | null;
	vendor_id?: string | null;
	amount_cents: number;
	currency: string;
	method: ApiPaymentMethod;
	occurred_on: string;
	reference?: string | null;
	provider?: string | null;
	provider_payment_id?: string | null;
	notes?: string | null;
	allocations?: ApiPaymentAllocationInput[];
}

export interface ApiPaymentAllocateBody {
	allocations: ApiPaymentAllocationInput[];
}

export interface ApiPaymentReverseBody {
	reason: string;
}

export interface ApiPaymentListParams {
	include_invoice_allocations?: boolean;
	limit?: number;
	cursor?: string;
	direction?: ApiPaymentDirection;
	client_id?: string;
	vendor_id?: string;
	status?: ApiPaymentStatus;
	/** Via payment_allocations join — mutually exclusive with bill_id. */
	invoice_id?: string;
	/** Via payment_allocations join — mutually exclusive with invoice_id. */
	bill_id?: string;
}

/** Row from `GET /api/v1/audit-events` (dictionary §9.2). */
export type ApiAuditActorType = 'user' | 'agent' | 'api_key' | 'system' | string;

export interface ApiAuditEvent {
	id: string;
	org_id: string | null;
	actor_type: ApiAuditActorType;
	actor_id: string | null;
	action: string;
	resource_type: string;
	resource_id: string | null;
	request_id: string | null;
	ip_address: string | null;
	user_agent: string | null;
	before_data: Record<string, unknown> | null;
	after_data: Record<string, unknown> | null;
	metadata: Record<string, unknown>;
	created_at: string;
}

/** List filters for org audit log (Owner/Admin). Dates are `YYYY-MM-DD`. */
export interface ApiAuditEventListParams {
	limit?: number;
	cursor?: string;
	/** Inclusive start date (`YYYY-MM-DD`). */
	from?: string;
	/** Inclusive end date (`YYYY-MM-DD`). */
	to?: string;
	/** Exact action code (e.g. `org.config_updated`) or prefix when BE supports it. */
	action?: string;
	actor_id?: string;
}

export interface ApiAssistantThread {
	id: string;
	org_id: string;
	owner_membership_id: string;
	created_at: string;
	updated_at: string;
	version: number;
	title: string;
	last_message_at: string;
}

export interface ApiAssistantMessageRecord {
	id: string;
	role: 'user' | 'assistant' | 'system';
	parts: unknown[];
	position?: number;
	created_at?: string;
}

export interface ApiAssistantThreadDetail extends ApiAssistantThread {
	messages: ApiAssistantMessageRecord[];
}

export type ApiAssistantJobScheduleType = 'once' | 'recurring';
export type ApiAssistantJobStatus = 'active' | 'paused' | 'completed' | 'cancelled';
export type ApiAssistantJobFrequency = 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly';
export type ApiAssistantJobDeliveryChannel = 'auto' | 'in_app' | 'email' | 'both';
export type ApiAssistantJobThreadMode = 'reuse_thread' | 'new_thread';
export type ApiAssistantJobRunStatus = 'running' | 'completed' | 'failed' | 'skipped';

export interface ApiAssistantScheduledJob {
	id: string;
	org_id: string;
	owner_membership_id: string;
	created_at: string;
	updated_at: string;
	version: number;
	name: string;
	prompt: string;
	schedule_type: ApiAssistantJobScheduleType;
	status: ApiAssistantJobStatus;
	run_at: string | null;
	frequency: ApiAssistantJobFrequency | null;
	interval_count: number;
	weekdays: number[] | null;
	day_of_month: number | null;
	month_of_year: number | null;
	month_end_policy: 'clamp' | 'last_day' | 'skip';
	local_run_time: string;
	timezone: string;
	start_on: string | null;
	anchor_on: string | null;
	end_on: string | null;
	max_occurrences: number | null;
	delivery_channel: ApiAssistantJobDeliveryChannel;
	thread_mode: ApiAssistantJobThreadMode;
	assistant_thread_id: string | null;
	next_run_at: string | null;
	last_run_at: string | null;
	last_run_status: ApiAssistantJobRunStatus | null;
	last_error_message: string | null;
	run_count: number;
	consecutive_failures: number;
	paused_at: string | null;
	completed_at: string | null;
	cancelled_at: string | null;
}

export interface ApiAssistantJobRun {
	id: string;
	org_id: string;
	job_id: string;
	occurrence_key: string;
	trigger: 'scheduled' | 'manual';
	scheduled_for: string | null;
	started_at: string;
	completed_at: string | null;
	status: ApiAssistantJobRunStatus;
	summary_preview: string | null;
	assistant_thread_id: string | null;
	assistant_message_id: string | null;
	tool_calls_used: string[];
	blocked_tools: string[];
	in_app_notified: boolean;
	email_sent: boolean;
	email_run_id: string | null;
	delivery_warning: string | null;
	error_code: string | null;
	error_message: string | null;
	created_at: string;
}

export interface ApiAssistantJobDetail extends ApiAssistantScheduledJob {
	runs: ApiAssistantJobRun[];
}

export interface ApiAssistantJobListMeta {
	agent_email_active: boolean;
	agent_email_address: string | null;
}

export interface ApiAssistantJobListResponse {
	data: ApiAssistantScheduledJob[];
	meta: ApiAssistantJobListMeta;
}

export interface ApiAssistantJobCreateBody {
	name: string;
	prompt: string;
	schedule_type: ApiAssistantJobScheduleType;
	run_at?: string | null;
	frequency?: ApiAssistantJobFrequency | null;
	interval_count?: number;
	weekdays?: number[] | null;
	day_of_month?: number | null;
	month_of_year?: number | null;
	month_end_policy?: 'clamp' | 'last_day' | 'skip';
	local_run_time?: string;
	timezone?: string;
	start_on?: string | null;
	end_on?: string | null;
	max_occurrences?: number | null;
	delivery_channel?: ApiAssistantJobDeliveryChannel;
	thread_mode?: ApiAssistantJobThreadMode;
}

export interface ApiAssistantJobUpdateBody extends Partial<ApiAssistantJobCreateBody> {
	status?: 'active' | 'paused' | 'cancelled';
}

export interface ApiAssistantJobRunResult {
	run_id: string;
	job_id: string;
	org_id: string;
	status: 'completed' | 'failed' | 'skipped';
	assistant_thread_id: string | null;
	in_app_notified: boolean;
	email_sent: boolean;
	delivery_warning: string | null;
	error_code: string | null;
	error_message: string | null;
}
