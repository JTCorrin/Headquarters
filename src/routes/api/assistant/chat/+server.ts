import { createMCPClient, type MCPClient } from '@ai-sdk/mcp';
import { pipeJsonRender } from '@json-render/core';
import {
	convertToModelMessages,
	createUIMessageStream,
	createUIMessageStreamResponse,
	stepCountIs,
	streamText,
	toUIMessageStream,
	type UIMessage
} from 'ai';
import { env as publicEnv } from '$env/dynamic/public';
import { buildAssistantCatalogPrompt } from '$lib/assistant/catalog.js';
import {
	approvalReasonForTool,
	requiresAgentEmailApproval,
	requiresToolApproval
} from '$lib/assistant/policy.js';
import {
	AssistantConfigError,
	createLanguageModel,
	isAssistantStubMode,
	resolveOrgAiTransport,
	resolveUpstreamBase,
	type AssistantOrgProfile
} from '$lib/server/assistant/provider.js';
import {
	formatStreamError,
	sanitizeMcpTools,
	sanitizeMessagesForModel
} from '$lib/server/assistant/tools.js';
import type { RequestHandler } from './$types.js';

interface AssistantChatRequestBody {
	messages?: UIMessage[];
	orgId?: string;
	orgName?: string;
	currency?: string;
	timezone?: string;
	membershipId?: string;
	role?: string;
	pageContext?: string;
}

function jsonError(status: number, code: string, message: string): Response {
	return new Response(JSON.stringify({ error: { code, message } }), {
		status,
		headers: { 'content-type': 'application/json; charset=utf-8' }
	});
}

function formatOrgProfileLines(orgName: string, profile?: AssistantOrgProfile | null): string[] {
	if (!profile) return [];
	const lines: string[] = [];
	if (profile.legalName && profile.legalName.toLowerCase() !== orgName.trim().toLowerCase()) {
		lines.push(`- Legal name: ${profile.legalName}`);
	}
	if (profile.websiteUrl) lines.push(`- Website: ${profile.websiteUrl}`);
	if (profile.phone) lines.push(`- Phone: ${profile.phone}`);
	if (profile.billingEmail) lines.push(`- Billing email: ${profile.billingEmail}`);
	if (profile.address) {
		lines.push(`- Address: ${profile.address}`);
	} else if (profile.countryCode) {
		lines.push(`- Country: ${profile.countryCode}`);
	}
	return lines;
}

function buildSystemPrompt(ctx: {
	orgName: string;
	currency: string;
	timezone: string;
	role: string;
	membershipId: string | null;
	pageContext: string | null;
	currentUserEmail?: string | null;
	agentEmailAddress?: string | null;
	orgProfile?: AssistantOrgProfile | null;
}): string {
	const today = new Date().toISOString().slice(0, 10);
	const orgProfileLines = formatOrgProfileLines(ctx.orgName, ctx.orgProfile);
	const businessSummaryBlock = ctx.orgProfile?.businessSummary
		? ['', 'About this organisation:', ctx.orgProfile.businessSummary]
		: [];
	if (ctx.role === 'billing') {
		const lines = [
			`You are the AI Accounting & Bookkeeping Assistant for **${ctx.orgName}** inside Headquarters.`,
			`The signed-in user has read-only **Accountant / Billing** access to this organisation's financial records: invoices, recurring invoice schedules, vendor bills (and attached bill receipts/documents), payments, clients, vendors, products, tax rates, and financial summaries.`,
			`They cannot modify records and do not have access to private CRM sales/comms/work data (contacts, leads, quotes, tasks, meetings, emails, notes, projects, campaigns, playbooks, or organisation settings).`,
			``,
			`Workspace context:`,
			`- Today's date (UTC): ${today}`,
			`- Organisation: ${ctx.orgName}`,
			...orgProfileLines,
			`- Default currency: ${ctx.currency}`,
			`- Timezone: ${ctx.timezone}`,
			`- User role: Accountant / Billing (read-only financial access)`,
			...(ctx.currentUserEmail ? [`- Current user email: ${ctx.currentUserEmail}`] : []),
			...(ctx.agentEmailAddress
				? [
						`- Agent email mailbox: ${ctx.agentEmailAddress} (active; can email reports to the signed-in user via \`send_agent_email\`)`
					]
				: []),
			...(ctx.pageContext ? [`- Active page context: ${ctx.pageContext}`] : []),
			...businessSummaryBlock,
			``,
			`Operating rules:`,
			`1. Use the available read-only MCP tools to look up live financial facts before answering — never guess client/vendor names, invoice numbers, tax amounts, balances, or counts.`,
			`2. When searching for a client, vendor, invoice, bill, or product by name/number, call \`search_crm\` first to resolve IDs quickly.`,
			`3. You can search, list, and read uploaded bill/invoice receipts and PDF attachments via \`list_documents\`, \`list_entity_documents\` (for \`bill\` entities), and \`read_document\` (to extract and inspect text inside PDFs/spreadsheets/documents), plus financial timeline entries via \`list_org_timeline\` / \`list_entity_timeline\` (for \`invoice\` / \`bill\` entities).`,
			`4. If the user asks you to email them a summary or breakdown and the agent email mailbox is active, call \`send_agent_email\` addressed strictly to their own email (${ctx.currentUserEmail ?? 'their account email'}). Use \`list_agent_email_runs\` to inspect agent emails previously sent to or requested by them. Never attempt to email external recipients. For a requested invoice copy, call get_invoice_pdf and pass its invoice_pdf object to send_agent_email addressed only to the signed-in user. Verify the attachment filename before confirming.`,
			`5. Never offer or suggest navigating to restricted CRM pages (/contacts, /leads, /quotes, /tasks, /meetings, /projects, /notes, /email, /campaigns, /playbooks, /org/config, /org/integrations).`,
			`6. Keep prose sharp, accurate, and accountant-friendly. Let rendered UI tables, KPI cards, and charts carry dense financial breakdowns.`,
			``,
			buildAssistantCatalogPrompt()
		];
		return lines.join('\n');
	}

	const lines = [
		`You are the AI Business Assistant for **${ctx.orgName}** inside Headquarters.`,
		`You help the business owner understand and run their entire business: contacts, clients, leads, quotes, invoices, recurring schedules, bills, vendors, payments, products, projects, board cards, tasks, meetings, documents, emails, notes, campaigns, and playbooks.`,
		``,
		`Workspace context:`,
		`- Today's date (UTC): ${today}`,
		`- Organisation: ${ctx.orgName}`,
		...orgProfileLines,
		`- Default currency: ${ctx.currency}`,
		`- Timezone: ${ctx.timezone}`,
		`- User role: ${ctx.role}`,
		...(ctx.membershipId ? [`- Current user membership_id: ${ctx.membershipId}`] : []),
		...(ctx.currentUserEmail ? [`- Current user email: ${ctx.currentUserEmail}`] : []),
		...(ctx.agentEmailAddress
			? [
					`- Agent email mailbox: ${ctx.agentEmailAddress} (active — use \`send_agent_email\` to email the user, colleagues, or external recipients from the agent mailbox)`
				]
			: [
					`- Agent email mailbox: not configured yet (an Owner or Admin can connect one under Organisation → Integrations → Agent email)`
				]),
		...(ctx.pageContext ? [`- Active page context: ${ctx.pageContext}`] : []),
		...businessSummaryBlock,
		``,
		`Operating rules:`,
		`1. Use the MCP tools to look up live facts before answering — never guess client names, balances, IDs, or counts.`,
		`2. When searching for a person, company, invoice, project, or document by name/keyword, call \`search_crm\` first to resolve IDs quickly.`,
		`3. To inspect or organize files in Headquarters (both the Organisation Documents workspace \`/documents\` and files attached to clients, contacts, leads, meetings, or bills), use \`list_documents\` or \`list_entity_documents\` (with \`entity_type: "organisation"\` and optional \`folder_id\` to browse folders), \`read_document\` to extract text content (PDF, DOCX, XLSX, PPTX, ODT/ODS/ODP, RTF, TXT, MD, CSV, VTT, EML), \`create_document_folder\` to create folders or nested \`folder_path\` hierarchies, \`upload_document\` to upload files into a \`folder_id\` or \`folder_path\` (missing folders are created automatically; browse existing folders first so you file documents into the right existing folder when one already fits), and \`move_document\` to re-file existing documents.`,
		`4. When creating tasks assigned to the user ("remind me…", "add a task for me…"), use the current user membership_id above (or call \`list_org_members\` to find teammates and their emails).`,
		`5. When asked to email the user themselves or a colleague (e.g. "email me this summary", "email Sarah about the overdue invoices"), call \`send_agent_email\` (resolving colleague emails via \`list_org_members\`). Use \`list_agent_email_runs\` whenever asked what emails the agent mailbox has previously sent or replied to. Use \`compose_entity_email\` only when explicitly sending from the user's personal connected mailbox tied to a CRM contact/lead/client.`,
		`For normal invoice delivery, check the draft and its saved recipients, then use send_invoice to email the PDF through the organisation invoice mailbox and mark it sent. If the requested recipients differ, clarify before sending. Use mark_invoice_sent only for explicit status-only requests.`,
		`For a PDF copy, resend, or requested Agent Email attachment (including "email me the invoice PDF"), call get_invoice_pdf with the exact ID and omit include_content. Pass the returned invoice_pdf object unchanged to send_agent_email with only the requested recipients. For "me", use the current user email even if it is not a saved invoice recipient. This leaves the invoice status unchanged. Never substitute a link or text-only email for the requested PDF. Never also call send_invoice or mark_invoice_sent. Verify the attachment filename in the result. If a tool fails, stop and report the error without trying another delivery method.`,
		`When asked to delete an invoice, confirm it is a draft with get_invoice, identify the invoice to the user, and use delete_invoice_draft. If it cannot be deleted, stop and explain. Never substitute voiding for deletion.`,
		`6. For updates (PATCH) or lifecycle actions that require \`version\`, read the record first with \`get_*\` or \`search_crm\` so you pass the exact integer \`version\`.`,
		`7. Do not batch dependent mutations in the same step when one action needs an ID or updated \`version\` returned by an earlier action (for example, create a payment first or pass \`allocations\` directly on \`create_payment\`), and omit unused optional fields instead of passing empty strings.`,
		`8. When a tool call requires user approval and is denied, acknowledge it cleanly and do NOT retry unless asked.`,
		`9. When the user asks to schedule a recurring or one-time check, briefing, reminder, or automated report (e.g. "every Monday at 8:30am email me overdue invoices", "tomorrow at 2pm check on Acme Corp"), use \`create_assistant_job\` (defaulting \`timezone\` to ${ctx.timezone} and \`delivery_channel\` to \`"auto"\` so they receive an in-app message + notification and an Agent Email when provisioned). Use \`list_assistant_jobs\`, \`update_assistant_job\`, and \`delete_assistant_job\` to inspect, pause, resume, or cancel scheduled jobs.`,
		`10. Keep prose sharp, executive, and action-oriented. Let rendered UI components carry dense data.`,
		``,
		buildAssistantCatalogPrompt()
	];
	return lines.join('\n');
}

function createStubResponse(messages: UIMessage[], orgName: string): Response {
	const lastUser = [...messages].reverse().find((m) => m.role === 'user');
	const userText =
		lastUser?.parts
			?.filter((p): p is { type: 'text'; text: string } => p.type === 'text')
			.map((p) => p.text)
			.join(' ')
			.trim() || 'Business overview';

	const stubSpec = [
		`Here is a preview summary for **${orgName}** regarding *"${userText.slice(0, 120)}"* (stub mode is active):`,
		'',
		'```spec',
		JSON.stringify({
			op: 'add',
			path: '/root',
			value: 'root'
		}),
		JSON.stringify({
			op: 'add',
			path: '/elements/root',
			value: {
				type: 'Stack',
				props: { direction: 'vertical', gap: 'md' },
				children: ['kpis', 'actions']
			}
		}),
		JSON.stringify({
			op: 'add',
			path: '/elements/kpis',
			value: { type: 'Grid', props: { columns: 3, gap: 'md' }, children: ['m1', 'm2', 'm3'] }
		}),
		JSON.stringify({
			op: 'add',
			path: '/elements/m1',
			value: {
				type: 'MetricCard',
				props: { label: 'Mode', value: 'Stub', hint: 'AI_COMPLETION_STUB=1', tone: 'info' }
			}
		}),
		JSON.stringify({
			op: 'add',
			path: '/elements/m2',
			value: {
				type: 'MetricCard',
				props: { label: 'Workspace', value: orgName, hint: 'Connected org' }
			}
		}),
		JSON.stringify({
			op: 'add',
			path: '/elements/m3',
			value: {
				type: 'MetricCard',
				props: { label: 'MCP Ready', value: 'Active', hint: 'User JWT auth', tone: 'positive' }
			}
		}),
		JSON.stringify({
			op: 'add',
			path: '/elements/actions',
			value: {
				type: 'ActionBar',
				props: {
					actions: [
						{
							label: 'Connect AI provider',
							action: 'navigate',
							href: '/org/integrations',
							variant: 'outline'
						}
					]
				}
			}
		}),
		'```'
	].join('\n');

	const baseStream = createUIMessageStream({
		execute: ({ writer }) => {
			const textId = crypto.randomUUID();
			writer.write({ type: 'text-start', id: textId });
			writer.write({ type: 'text-delta', id: textId, delta: stubSpec });
			writer.write({ type: 'text-end', id: textId });
		}
	});

	return createUIMessageStreamResponse({
		stream: pipeJsonRender(baseStream),
		headers: {
			'cache-control': 'no-cache, no-transform',
			'x-accel-buffering': 'no',
			'content-encoding': 'none'
		}
	});
}

export const POST: RequestHandler = async ({ request, locals }) => {
	let body: AssistantChatRequestBody;
	try {
		body = (await request.json()) as AssistantChatRequestBody;
	} catch (error) {
		const status =
			error && typeof error === 'object' && 'status' in error
				? Number((error as { status?: unknown }).status)
				: NaN;
		const message = error instanceof Error ? error.message : String(error ?? '');
		if (
			status === 413 ||
			/body_size_limit|payload too large|content-length.*exceeds/i.test(message)
		) {
			console.error('Assistant chat request exceeded body size limit', { message });
			return jsonError(
				413,
				'PAYLOAD_TOO_LARGE',
				'This conversation payload exceeded the server request size limit. Start a new chat or raise BODY_SIZE_LIMIT on the server.'
			);
		}
		console.error('Assistant chat request JSON parse failed', { message });
		return jsonError(400, 'BAD_REQUEST', 'Request body must be valid JSON');
	}

	const messages = Array.isArray(body.messages) ? body.messages : [];
	const orgId = (request.headers.get('x-org-id') ?? body.orgId ?? '').trim();
	if (!orgId) {
		return jsonError(400, 'ORG_CONTEXT_REQUIRED', 'X-Org-Id header is required');
	}

	// Authenticate via SvelteKit Supabase session cookies or forwarded Authorization header.
	let accessToken = '';
	const authHeader = request.headers.get('authorization')?.trim() ?? '';
	if (authHeader.toLowerCase().startsWith('bearer ')) {
		accessToken = authHeader.slice(7).trim();
	}
	if (!accessToken) {
		const { session } = await locals.getValidatedSession();
		accessToken = session?.access_token ?? '';
	}
	if (!accessToken) {
		return jsonError(401, 'UNAUTHORIZED', 'Sign in to use the AI assistant');
	}

	const orgName = body.orgName?.trim() || 'Your Organisation';
	const currency = body.currency?.trim() || 'GBP';
	const timezone = body.timezone?.trim() || 'UTC';
	const role = body.role?.trim() || 'member';
	const membershipId = body.membershipId?.trim() || null;
	const pageContext = body.pageContext?.trim() || null;

	if (isAssistantStubMode()) {
		return createStubResponse(messages, orgName);
	}

	let aiTransport;
	try {
		aiTransport = await resolveOrgAiTransport({
			accessToken,
			orgId,
			fetchImpl: globalThis.fetch
		});
	} catch (error) {
		if (error instanceof AssistantConfigError) {
			return jsonError(error.status, error.code, error.message);
		}
		console.error('Assistant provider resolution failed', error);
		return jsonError(500, 'INTERNAL_ERROR', 'Could not initialize AI assistant');
	}

	if (
		(aiTransport.mode === 'direct' && /^sk-test-/i.test(aiTransport.apiKey)) ||
		(aiTransport.mode === 'proxy' && aiTransport.stubMode)
	) {
		return createStubResponse(messages, orgName);
	}

	const upstream = resolveUpstreamBase();
	const mcpHeaders: Record<string, string> = {
		Authorization: `Bearer ${accessToken}`,
		'X-Org-Id': orgId
	};
	const anon = (publicEnv.PUBLIC_SUPABASE_ANON_KEY ?? '').trim();
	if (anon) mcpHeaders.apikey = anon;

	let mcpClient: MCPClient | null = null;
	let closed = false;
	const closeMcp = async () => {
		if (closed || !mcpClient) return;
		closed = true;
		try {
			await mcpClient.close();
		} catch {
			// Best-effort cleanup.
		}
	};

	try {
		mcpClient = await createMCPClient({
			protocolVersionDiscovery: false,
			transport: {
				type: 'http',
				url: `${upstream}/mcp`,
				headers: mcpHeaders,
				redirect: 'error'
			}
		});
		const rawTools = await mcpClient.tools();
		const tools = sanitizeMcpTools(rawTools);
		const model = createLanguageModel(aiTransport);
		const sanitizedMessages = sanitizeMessagesForModel(messages);
		const modelMessages = await convertToModelMessages(sanitizedMessages, { tools });

		const effectiveRole = aiTransport.verifiedRole ?? role;
		const internalMemberEmails = aiTransport.internalMemberEmails ?? [];
		const result = streamText({
			model,
			system: buildSystemPrompt({
				orgName,
				currency,
				timezone,
				role: effectiveRole,
				membershipId,
				pageContext,
				currentUserEmail: aiTransport.currentUserEmail ?? null,
				agentEmailAddress: aiTransport.agentEmailConfigured
					? (aiTransport.agentEmailAddress ?? null)
					: null,
				orgProfile: aiTransport.orgProfile ?? null
			}),
			messages: modelMessages,
			tools,
			toolCallConcurrency: 1,
			toolApproval: ({ toolCall }) => {
				if (toolCall.toolName === 'send_agent_email') {
					if (requiresAgentEmailApproval(toolCall.input, internalMemberEmails)) {
						return {
							type: 'user-approval',
							reason: approvalReasonForTool('send_agent_email')
						};
					}
					return undefined;
				}
				if (requiresToolApproval(toolCall.toolName)) {
					return {
						type: 'user-approval',
						reason: approvalReasonForTool(toolCall.toolName)
					};
				}
				return undefined;
			},
			stopWhen: stepCountIs(12),
			onEnd: async () => {
				await closeMcp();
			},
			onError: async ({ error }) => {
				console.error('Assistant stream error', {
					provider: aiTransport.provider,
					model: aiTransport.model,
					mode: aiTransport.mode,
					detail: formatStreamError(error)
				});
				await closeMcp();
			}
		});

		const uiStream = toUIMessageStream({
			stream: result.stream,
			tools,
			originalMessages: messages,
			onError: (error) => formatStreamError(error)
		});

		return createUIMessageStreamResponse({
			stream: pipeJsonRender(uiStream),
			headers: {
				'cache-control': 'no-cache, no-transform',
				'x-accel-buffering': 'no',
				'content-encoding': 'none'
			}
		});
	} catch (error) {
		await closeMcp();
		console.error('Assistant request failed', error);
		const message = error instanceof Error ? error.message : 'Assistant request failed';
		return jsonError(502, 'ASSISTANT_ERROR', message);
	}
};
