import { isToolUIPart, type UIMessage } from 'ai';

/**
 * Tool governance & UX metadata for the Headquarters AI Business Assistant.
 *
 * - Read tools & low-risk reversible creates/updates run automatically.
 * - High-impact external, financial-final, or destructive tools require
 *   explicit inline user approval via AI SDK `toolApproval`.
 */

export const APPROVAL_REQUIRED_TOOLS = new Set<string>([
	'send_invoice',
	'void_invoice',
	'delete_invoice_draft',
	'send_quote',
	'accept_quote',
	'reject_quote',
	'create_payment',
	'allocate_payment',
	'reverse_payment',
	'compose_entity_email',
	'reply_email',
	'launch_campaign',
	'cancel_campaign',
	'activate_recurring_invoice',
	'pause_recurring_invoice',
	'resume_recurring_invoice',
	'cancel_recurring_invoice',
	'convert_lead',
	'delete_card',
	'delete_email_template',
	'delete_tag'
]);

const MUTATING_PREFIXES = [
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
	'move_'
];

export function requiresToolApproval(toolName: string): boolean {
	return APPROVAL_REQUIRED_TOOLS.has(toolName);
}

/**
 * Dynamic approval policy for `send_agent_email`:
 * - Auto-sends when every `to` and `cc` address belongs to an active member of
 *   the current organisation (colleagues or the signed-in user themselves).
 * - Requires inline user approval whenever any recipient is external (or if
 *   recipients cannot be verified).
 */
export function requiresAgentEmailApproval(
	input: unknown,
	internalMemberEmails: Iterable<string>
): boolean {
	if (!input || typeof input !== 'object' || Array.isArray(input)) return true;
	const internal = new Set<string>();
	for (const email of internalMemberEmails) {
		const cleaned = email.trim().toLowerCase();
		if (cleaned) internal.add(cleaned);
	}
	if (internal.size === 0) return true;

	const rec = input as { to?: unknown; cc?: unknown };
	const collect = (raw: unknown): string[] | null => {
		if (raw == null) return [];
		const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : null;
		if (!list) return null;
		const out: string[] = [];
		for (const item of list) {
			if (typeof item !== 'string') return null;
			const cleaned = item.trim().toLowerCase();
			if (cleaned) out.push(cleaned);
		}
		return out;
	};

	const to = collect(rec.to);
	const cc = collect(rec.cc);
	if (!to || !cc || to.length === 0) return true;

	return [...to, ...cc].some((addr) => !internal.has(addr));
}

export function isMutatingTool(toolName: string): boolean {
	return MUTATING_PREFIXES.some((prefix) => toolName.startsWith(prefix));
}

export function approvalReasonForTool(toolName: string): string {
	switch (toolName) {
		case 'send_invoice':
			return 'Emails the invoice PDF to the client and marks it sent.';
		case 'delete_invoice_draft':
			return 'Removes this draft from your invoice list without creating a void record.';
		case 'void_invoice':
			return 'Keeps a permanent void record in your books. Only drafts can be deleted.';
		case 'send_quote':
			return 'Marks this quote as sent and locks draft editing.';
		case 'accept_quote':
			return 'Marks this quote as accepted.';
		case 'reject_quote':
			return 'Marks this quote as rejected.';
		case 'create_payment':
			return 'Records a financial payment in your ledger.';
		case 'allocate_payment':
			return 'Allocates payment funds to invoices or bills.';
		case 'reverse_payment':
			return 'Reverses a recorded payment and reopens balances.';
		case 'compose_entity_email':
			return 'Sends a live email from your connected mailbox.';
		case 'reply_email':
			return 'Sends a live email reply from your connected mailbox.';
		case 'send_agent_email':
			return 'Sends an email to external recipient(s) from your Headquarters agent mailbox.';
		case 'launch_campaign':
			return 'Freezes recipients and starts sending campaign emails.';
		case 'cancel_campaign':
			return 'Cancels an active or scheduled email campaign.';
		case 'activate_recurring_invoice':
			return 'Activates this recurring schedule to start generating invoices automatically.';
		case 'pause_recurring_invoice':
			return 'Pauses this active recurring invoice schedule.';
		case 'resume_recurring_invoice':
			return 'Resumes this paused recurring invoice schedule.';
		case 'cancel_recurring_invoice':
			return 'Permanently cancels this recurring invoice schedule.';
		case 'convert_lead':
			return 'Converts this lead to won and creates/links a client.';
		case 'delete_card':
		case 'delete_email_template':
		case 'delete_tag':
			return 'Removes this record from active views.';
		default:
			return 'This action modifies external or financial records.';
	}
}

const TOOL_LABELS: Record<string, string> = {
	search_crm: 'Search workspace',
	get_dashboard_summary: 'Load financial summary',
	list_org_members: 'Load team members',
	get_org_config: 'Load org settings',
	list_tax_rates: 'Load tax rates',
	list_org_timeline: 'Load recent activity',
	list_entity_timeline: 'Load entity timeline',
	list_contacts: 'List contacts',
	get_contact: 'Get contact',
	create_contact: 'Create contact',
	update_contact: 'Update contact',
	list_clients: 'List clients',
	get_client: 'Get client',
	create_client: 'Create client',
	update_client: 'Update client',
	list_leads: 'List leads',
	get_lead: 'Get lead',
	create_lead: 'Create lead',
	update_lead: 'Update lead',
	convert_lead: 'Convert lead to client',
	list_tasks: 'List tasks',
	get_task: 'Get task',
	create_task: 'Create task',
	update_task: 'Update task',
	add_timeline_note: 'Add timeline note',
	update_timeline_note: 'Edit timeline note',
	list_projects: 'List projects',
	get_project: 'Get project',
	create_project: 'Create project',
	update_project: 'Update project',
	create_card: 'Create board card',
	update_card: 'Update board card',
	delete_card: 'Delete board card',
	list_meetings: 'List meetings',
	get_meeting: 'Get meeting',
	create_meeting: 'Create meeting',
	update_meeting: 'Update meeting',
	list_quotes: 'List quotes',
	get_quote: 'Get quote',
	create_quote: 'Create draft quote',
	update_quote: 'Update draft quote',
	send_quote: 'Send quote',
	accept_quote: 'Accept quote',
	reject_quote: 'Reject quote',
	list_invoices: 'List invoices',
	get_invoice: 'Get invoice',
	get_invoice_pdf: 'Get invoice PDF',
	create_invoice: 'Create draft invoice',
	update_invoice: 'Update draft invoice',
	mark_invoice_sent: 'Mark invoice sent',
	send_invoice: 'Email & send invoice',
	void_invoice: 'Void invoice',
	delete_invoice_draft: 'Delete invoice draft',
	create_invoice_from_quote: 'Create invoice from quote',
	list_payments: 'List payments',
	get_payment: 'Get payment',
	create_payment: 'Record payment',
	allocate_payment: 'Allocate payment',
	reverse_payment: 'Reverse payment',
	list_products: 'List products',
	get_product: 'Get product',
	create_product: 'Create product',
	update_product: 'Update product',
	adjust_product_stock: 'Adjust product stock',
	list_product_categories: 'List product categories',
	get_product_category: 'Get product category',
	create_product_category: 'Create product category',
	update_product_category: 'Update product category',
	list_vendors: 'List vendors',
	get_vendor: 'Get vendor',
	create_vendor: 'Create vendor',
	update_vendor: 'Update vendor',
	list_bills: 'List bills',
	get_bill: 'Get bill',
	create_bill: 'Create draft bill',
	update_bill: 'Update draft bill',
	list_recurring_invoices: 'List recurring schedules',
	get_recurring_invoice: 'Get recurring schedule',
	create_recurring_invoice: 'Create recurring schedule',
	update_recurring_invoice: 'Update recurring schedule',
	activate_recurring_invoice: 'Activate recurring schedule',
	pause_recurring_invoice: 'Pause recurring schedule',
	resume_recurring_invoice: 'Resume recurring schedule',
	cancel_recurring_invoice: 'Cancel recurring schedule',
	list_notes: 'List private notes',
	get_note: 'Get private note',
	create_note: 'Create note',
	update_note: 'Update note',
	list_my_emails: 'Check inbox emails',
	list_entity_emails: 'List entity emails',
	compose_entity_email: 'Send email',
	reply_email: 'Send email reply',
	send_agent_email: 'Send agent email',
	list_email_templates: 'List email templates',
	get_email_template: 'Get email template',
	create_email_template: 'Create email template',
	update_email_template: 'Update email template',
	delete_email_template: 'Delete email template',
	list_tags: 'List tags',
	create_tag: 'Create tag',
	update_tag: 'Update tag',
	delete_tag: 'Delete tag',
	list_entity_tags: 'List entity tags',
	replace_entity_tags: 'Update entity tags',
	list_campaigns: 'List campaigns',
	get_campaign: 'Get campaign',
	create_campaign: 'Create campaign',
	update_campaign: 'Update campaign',
	launch_campaign: 'Launch campaign',
	cancel_campaign: 'Cancel campaign',
	list_documents: 'List documents',
	list_entity_documents: 'Browse entity documents',
	read_document: 'Read document',
	create_document_folder: 'Create document folder',
	upload_document: 'Upload document',
	create_document_upload_url: 'Prepare large document upload',
	finalize_document_upload: 'Finalize document upload',
	move_document: 'Move document',
	list_playbooks: 'List playbooks',
	get_playbook: 'Get playbook',
	list_notifications: 'Check notifications',
	list_assistant_jobs: 'List scheduled jobs',
	get_assistant_job: 'Get scheduled job',
	create_assistant_job: 'Schedule assistant job',
	update_assistant_job: 'Update scheduled job',
	delete_assistant_job: 'Delete scheduled job',
	ask_ai_assistant: 'Ask AI Assistant'
};

export function labelForTool(toolName: string): string {
	return (
		TOOL_LABELS[toolName] ??
		toolName.replace(/_/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase())
	);
}

/**
 * MCP tools return HTTP 200 JSON-RPC results with `{ isError: true }` on
 * validation/conflict/permission failures so the MCP session stays alive.
 * AI SDK surfaces those as `state: 'output-available'`, so UI and mutation
 * hooks must inspect `isError` explicitly.
 */
export function isMcpToolError(output: unknown): boolean {
	if (!output || typeof output !== 'object' || Array.isArray(output)) return false;
	return (output as { isError?: unknown }).isError === true;
}

function formatErrorObject(errObj: unknown): string | null {
	if (!errObj || typeof errObj !== 'object' || Array.isArray(errObj)) return null;
	const rec = errObj as {
		message?: unknown;
		code?: unknown;
		fields?: unknown;
	};
	const message = typeof rec.message === 'string' && rec.message.trim() ? rec.message.trim() : null;
	const fields =
		rec.fields && typeof rec.fields === 'object' && !Array.isArray(rec.fields)
			? Object.entries(rec.fields as Record<string, unknown>)
					.filter(([, val]) => typeof val === 'string' && val.trim().length > 0)
					.map(([key, val]) => `${key}: ${String(val).trim()}`)
			: [];
	if (message && fields.length > 0) {
		return `${message} (${fields.join('; ')})`;
	}
	if (message) return message;
	if (fields.length > 0) return fields.join('; ');
	return null;
}

export function extractMcpToolErrorMessage(output: unknown): string | null {
	if (!isMcpToolError(output)) return null;
	const rec = output as {
		structuredContent?: { error?: unknown };
		content?: Array<{ type?: unknown; text?: unknown }>;
	};

	const fromStructured = formatErrorObject(rec.structuredContent?.error);
	if (fromStructured) return fromStructured;

	if (Array.isArray(rec.content)) {
		const textPart = rec.content.find(
			(item) => item && item.type === 'text' && typeof item.text === 'string' && item.text.trim()
		);
		if (textPart && typeof textPart.text === 'string') {
			const raw = textPart.text.trim();
			try {
				const parsed = JSON.parse(raw) as { error?: unknown; message?: unknown };
				const fromJson = formatErrorObject(parsed?.error ?? parsed);
				if (fromJson) return fromJson;
			} catch {
				// Non-JSON text error payload.
			}
			return raw.slice(0, 400);
		}
	}

	return 'Action failed on the server.';
}

const DEFAULT_MAX_TOOL_TEXT_CHARS = 32_768;
const DEFAULT_MAX_RECENT_TOOL_CHARS = 24_000;
const DEFAULT_MAX_OLDER_TOOL_CHARS = 4_000;

function compactJsonOrTruncate(text: string, maxChars: number): string {
	let compacted = text;
	const trimmed = text.trim();
	if (
		(trimmed.startsWith('{') && trimmed.endsWith('}')) ||
		(trimmed.startsWith('[') && trimmed.endsWith(']'))
	) {
		try {
			compacted = JSON.stringify(JSON.parse(trimmed));
		} catch {
			// Keep original text if not valid JSON.
		}
	}
	if (compacted.length <= maxChars) return compacted;
	return `${compacted.slice(0, maxChars)}\n… [truncated ${compacted.length - maxChars} chars]`;
}

/**
 * Strips redundant `structuredContent` duplicates from successful MCP tool
 * outputs and minifies pretty-printed JSON text so conversation payloads stay
 * compact (preventing `@sveltejs/adapter-node` 512K `BODY_SIZE_LIMIT` 413s).
 * Error outputs (`isError: true`) are preserved intact so UI error pills keep
 * full structured field diagnostics.
 */
export function compactMcpToolOutput(
	output: unknown,
	maxTextChars = DEFAULT_MAX_TOOL_TEXT_CHARS
): unknown {
	if (!output || typeof output !== 'object' || Array.isArray(output)) {
		if (typeof output === 'string' && output.length > maxTextChars) {
			return compactJsonOrTruncate(output, maxTextChars);
		}
		return output;
	}

	if (isMcpToolError(output)) {
		return output;
	}

	const rec = output as Record<string, unknown>;
	if (Array.isArray(rec.content)) {
		const nextContent = rec.content.map((item) => {
			if (
				item &&
				typeof item === 'object' &&
				!Array.isArray(item) &&
				(item as { type?: unknown }).type === 'text' &&
				typeof (item as { text?: unknown }).text === 'string'
			) {
				const textItem = item as { type: 'text'; text: string };
				return {
					...textItem,
					text: compactJsonOrTruncate(textItem.text, maxTextChars)
				};
			}
			return item;
		});
		return {
			content: nextContent,
			isError: false
		};
	}

	return output;
}

/**
 * Produces a lightweight copy of UIMessages suitable for POSTing to
 * `/api/assistant/chat` without mutating the rendered UI state:
 * - Drops UI-only `data-spec` json-render patch parts (ignored by the LLM).
 * - Compacts resolved tool outputs (strips duplicate `structuredContent` and
 *   trims oversized historical tool blobs from older turns).
 * - Preserves all `approval-requested` and `approval-responded` parts untouched.
 */
export function compactMessagesForRequest(
	messages: UIMessage[],
	options?: { maxRecentToolChars?: number; maxOlderToolChars?: number }
): UIMessage[] {
	const maxRecent = options?.maxRecentToolChars ?? DEFAULT_MAX_RECENT_TOOL_CHARS;
	const maxOlder = options?.maxOlderToolChars ?? DEFAULT_MAX_OLDER_TOOL_CHARS;
	const lastMessageIndex = messages.length - 1;

	return messages.map((message, messageIndex) => {
		if (
			message.role !== 'assistant' ||
			!Array.isArray(message.parts) ||
			message.parts.length === 0
		) {
			return message;
		}

		const isRecent = messageIndex >= lastMessageIndex - 1;
		const charBudget = isRecent ? maxRecent : maxOlder;
		const nextParts: UIMessage['parts'] = [];

		for (const part of message.parts) {
			if ((part as { type?: unknown }).type === 'data-spec') {
				continue;
			}
			if (isToolUIPart(part)) {
				const rec = part as unknown as Record<string, unknown>;
				if (rec.state === 'output-available' && 'output' in rec) {
					nextParts.push({
						...rec,
						output: compactMcpToolOutput(rec.output, charBudget)
					} as unknown as UIMessage['parts'][number]);
					continue;
				}
			}
			nextParts.push(part);
		}

		return {
			...message,
			parts: nextParts
		};
	});
}

const DEFAULT_PERSIST_TOOL_CHARS = 6_000;
const DEFAULT_PERSIST_BATCH_BYTES = 200_000;

export interface PersistableAssistantMessage {
	id: string;
	role: 'user' | 'assistant' | 'system';
	parts: unknown[];
	position: number;
}

/**
 * Prepares UIMessages for saving to `assistant_messages`:
 * - Keeps UI `data-spec` parts so charts/tables re-render when the thread is reopened.
 * - Compacts successful resolved tool outputs (drops duplicate `structuredContent`,
 *   minifies JSON, caps huge blobs) so long multi-tool threads stay compact.
 * - Preserves each message's true conversation `position` for incremental/chunked upserts.
 */
export function compactMessagesForPersistence(
	messages: UIMessage[],
	options?: { maxToolChars?: number }
): PersistableAssistantMessage[] {
	const maxToolChars = options?.maxToolChars ?? DEFAULT_PERSIST_TOOL_CHARS;

	return messages.map((message, index) => {
		const role: 'user' | 'assistant' | 'system' =
			message.role === 'user' || message.role === 'assistant' || message.role === 'system'
				? message.role
				: 'assistant';

		if (role !== 'assistant' || !Array.isArray(message.parts) || message.parts.length === 0) {
			return {
				id: message.id,
				role,
				parts: Array.isArray(message.parts) ? (message.parts as unknown[]) : [],
				position: index
			};
		}

		const nextParts: unknown[] = [];
		for (const part of message.parts) {
			if (isToolUIPart(part)) {
				const rec = part as unknown as Record<string, unknown>;
				if (rec.state === 'output-available' && 'output' in rec) {
					nextParts.push({
						...rec,
						output: compactMcpToolOutput(rec.output, maxToolChars)
					});
					continue;
				}
			}
			nextParts.push(part);
		}

		return {
			id: message.id,
			role,
			parts: nextParts,
			position: index
		};
	});
}

/**
 * Splits persistable messages into UTF-8 byte-bounded batches so `PUT /messages`
 * stays comfortably under both `@sveltejs/adapter-node`'s 512 KiB default proxy
 * limit and the Edge Function JSON body limit.
 */
export function chunkMessagesForPersistence(
	messages: PersistableAssistantMessage[],
	maxBatchBytes = DEFAULT_PERSIST_BATCH_BYTES
): PersistableAssistantMessage[][] {
	if (messages.length === 0) return [];
	const encoder = new TextEncoder();
	const budget = Math.max(8_192, maxBatchBytes);
	const batches: PersistableAssistantMessage[][] = [];
	let current: PersistableAssistantMessage[] = [];
	let currentBytes = 64; // JSON envelope overhead

	for (const msg of messages) {
		const msgBytes = encoder.encode(JSON.stringify(msg)).byteLength + 2;
		if (current.length > 0 && currentBytes + msgBytes > budget) {
			batches.push(current);
			current = [msg];
			currentBytes = 64 + msgBytes;
		} else {
			current.push(msg);
			currentBytes += msgBytes;
		}
	}

	if (current.length > 0) {
		batches.push(current);
	}
	return batches;
}
