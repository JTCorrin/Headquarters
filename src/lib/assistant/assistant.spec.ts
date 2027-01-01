import type { UIMessage } from 'ai';
import { describe, expect, it } from 'vitest';
import { assistantCatalog, buildAssistantCatalogPrompt } from './catalog.js';
import {
	approvalReasonForTool,
	chunkMessagesForPersistence,
	compactMcpToolOutput,
	compactMessagesForPersistence,
	compactMessagesForRequest,
	extractMcpToolErrorMessage,
	isMcpToolError,
	isMutatingTool,
	labelForTool,
	requiresAgentEmailApproval,
	requiresToolApproval
} from './policy.js';

describe('assistant catalog & policy', () => {
	it('generates an inline system prompt documenting all CRM generative UI components', () => {
		const prompt = buildAssistantCatalogPrompt();
		for (const name of [
			'Stack',
			'Grid',
			'Card',
			'MetricCard',
			'AlertBanner',
			'EntityCard',
			'DataTable',
			'TaskChecklist',
			'TimelineFeed',
			'BarChart',
			'LineChart',
			'DonutChart',
			'ActionBar'
		]) {
			expect(prompt).toContain(name);
		}
		expect(prompt).toContain('```spec');
		expect(assistantCatalog.componentNames).toContain('DataTable');
		expect(assistantCatalog.componentNames).toContain('BarChart');
	});

	it('gates high-impact external/financial/destructive tools behind user approval', () => {
		for (const gated of [
			'send_invoice',
			'void_invoice',
			'delete_invoice_draft',
			'send_quote',
			'accept_quote',
			'create_payment',
			'reverse_payment',
			'compose_entity_email',
			'reply_email',
			'launch_campaign',
			'convert_lead',
			'delete_card'
		]) {
			expect(requiresToolApproval(gated)).toBe(true);
			expect(approvalReasonForTool(gated).length).toBeGreaterThan(10);
		}

		for (const autoAllowed of [
			'search_crm',
			'get_dashboard_summary',
			'list_invoices',
			'create_task',
			'update_task',
			'create_invoice',
			'create_note',
			'add_timeline_note'
		]) {
			expect(requiresToolApproval(autoAllowed)).toBe(false);
		}
	});

	it('distinguishes mutating tools from read-only tools for dashboard pulse sync', () => {
		expect(isMutatingTool('create_task')).toBe(true);
		expect(isMutatingTool('update_invoice')).toBe(true);
		expect(isMutatingTool('send_invoice')).toBe(true);
		expect(isMutatingTool('convert_lead')).toBe(true);
		expect(isMutatingTool('upload_document')).toBe(true);
		expect(isMutatingTool('move_document')).toBe(true);
		expect(isMutatingTool('finalize_document_upload')).toBe(true);
		expect(isMutatingTool('create_assistant_job')).toBe(true);

		expect(isMutatingTool('search_crm')).toBe(false);
		expect(isMutatingTool('get_dashboard_summary')).toBe(false);
		expect(isMutatingTool('list_clients')).toBe(false);
		expect(isMutatingTool('get_invoice')).toBe(false);
		expect(isMutatingTool('list_assistant_jobs')).toBe(false);
	});

	it('produces human-friendly labels for known and fallback tools', () => {
		expect(labelForTool('send_invoice')).toBe('Email & send invoice');
		expect(labelForTool('search_crm')).toBe('Search workspace');
		expect(labelForTool('list_documents')).toBe('List documents');
		expect(labelForTool('read_document')).toBe('Read document');
		expect(labelForTool('upload_document')).toBe('Upload document');
		expect(labelForTool('create_document_folder')).toBe('Create document folder');
		expect(labelForTool('create_assistant_job')).toBe('Schedule assistant job');
		expect(labelForTool('custom_future_tool')).toBe('Custom Future Tool');
	});

	it('detects MCP isError tool outputs and extracts structured validation details', () => {
		expect(isMcpToolError(null)).toBe(false);
		expect(isMcpToolError({ isError: false, content: [] })).toBe(false);
		expect(extractMcpToolErrorMessage({ isError: false })).toBeNull();

		const structuredFailure = {
			isError: true,
			structuredContent: {
				error: {
					code: 'VALIDATION_ERROR',
					message: 'Payment validation failed',
					fields: { vendor_id: 'Must be a UUID' }
				}
			},
			content: [{ type: 'text', text: '{"error":{"message":"ignored"}}' }]
		};
		expect(isMcpToolError(structuredFailure)).toBe(true);
		expect(extractMcpToolErrorMessage(structuredFailure)).toBe(
			'Payment validation failed (vendor_id: Must be a UUID)'
		);

		const textJsonFailure = {
			isError: true,
			content: [
				{
					type: 'text',
					text: JSON.stringify({
						error: { code: 'CONFLICT', message: 'An identical request is already in progress' }
					})
				}
			]
		};
		expect(extractMcpToolErrorMessage(textJsonFailure)).toBe(
			'An identical request is already in progress'
		);

		expect(
			extractMcpToolErrorMessage({
				isError: true,
				content: [{ type: 'text', text: 'Unexpected upstream failure' }]
			})
		).toBe('Unexpected upstream failure');
	});

	it('compacts outgoing chat messages by stripping data-spec patches and duplicate structuredContent while preserving approvals', () => {
		const hugePayload = { items: Array.from({ length: 120 }, (_, i) => ({ id: i, name: 'Acme' })) };
		const messages: UIMessage[] = [
			{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'List everything' }] },
			{
				id: 'a1',
				role: 'assistant',
				parts: [
					{
						type: 'dynamic-tool',
						toolName: 'list_invoices',
						toolCallId: 'tc-old',
						state: 'output-available',
						input: {},
						output: {
							content: [{ type: 'text', text: JSON.stringify(hugePayload, null, 2) }],
							structuredContent: hugePayload,
							isError: false
						}
					} as unknown as UIMessage['parts'][number],
					{
						type: 'data-spec',
						data: { type: 'patch', patch: { op: 'add', path: '/root', value: 'root' } }
					} as unknown as UIMessage['parts'][number]
				]
			},
			{ id: 'u2', role: 'user', parts: [{ type: 'text', text: 'Record payments' }] },
			{
				id: 'a2',
				role: 'assistant',
				parts: [
					{
						type: 'dynamic-tool',
						toolName: 'create_payment',
						toolCallId: 'tc-pay',
						state: 'approval-responded',
						input: { direction: 'inbound', amount_cents: 5000 },
						approval: { id: 'ap-1', approved: true }
					} as unknown as UIMessage['parts'][number]
				]
			}
		];

		const compacted = compactMessagesForRequest(messages, {
			maxRecentToolChars: 1000,
			maxOlderToolChars: 200
		});

		const olderParts = compacted[1].parts as Array<Record<string, unknown>>;
		expect(olderParts).toHaveLength(1); // data-spec stripped
		const olderOutput = olderParts[0].output as {
			content: Array<{ text: string }>;
			structuredContent?: unknown;
		};
		expect(olderOutput.structuredContent).toBeUndefined();
		expect(olderOutput.content[0].text).toContain('[truncated');
		// Original messages were not mutated
		expect(messages[1].parts as Array<Record<string, unknown>>).toHaveLength(2);
		// Active approval-responded part preserved untouched
		expect(compacted[3]).toEqual(messages[3]);
		// Direct helper preserves error payloads
		const errOut = { isError: true, structuredContent: { error: { message: 'Boom' } } };
		expect(compactMcpToolOutput(errOut)).toEqual(errOut);
	});

	it('auto-allows send_agent_email for internal org members and requires approval for external recipients', () => {
		const team = ['alice@acme.test', 'bob@acme.test'];

		expect(
			requiresAgentEmailApproval({ to: ['Alice@Acme.test'], subject: 'Hi', body_text: 'Yo' }, team)
		).toBe(false);
		expect(
			requiresAgentEmailApproval(
				{ to: ['alice@acme.test'], cc: ['bob@acme.test'], subject: 'Hi', body_text: 'Yo' },
				team
			)
		).toBe(false);
		expect(
			requiresAgentEmailApproval(
				{ to: ['alice@acme.test', 'client@external.com'], subject: 'Hi', body_text: 'Yo' },
				team
			)
		).toBe(true);
		expect(
			requiresAgentEmailApproval(
				{ to: ['alice@acme.test'], cc: ['client@external.com'], subject: 'Hi', body_text: 'Yo' },
				team
			)
		).toBe(true);
		expect(requiresAgentEmailApproval({ to: [] }, team)).toBe(true);
		expect(requiresAgentEmailApproval({ to: ['alice@acme.test'] }, [])).toBe(true);
	});

	it('compacts tool outputs for persistence while preserving data-spec UI cards and positions', () => {
		const bigList = Array.from({ length: 60 }, (_, i) => ({
			id: `inv-${i}`,
			number: `INV-${1000 + i}`,
			notes: 'x'.repeat(200)
		}));
		const messages: UIMessage[] = [
			{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Allocate payments' }] },
			{
				id: 'a1',
				role: 'assistant',
				parts: [
					{
						type: 'tool-list_invoices',
						toolCallId: 'tc-1',
						state: 'output-available',
						input: {},
						output: {
							content: [{ type: 'text', text: JSON.stringify(bigList, null, 2) }],
							structuredContent: { data: bigList },
							isError: false
						}
					} as unknown as UIMessage['parts'][number],
					{
						type: 'data-spec',
						data: { type: 'patch', patch: { op: 'add', path: '/root', value: 'card-1' } }
					} as unknown as UIMessage['parts'][number],
					{ type: 'text', text: 'Allocated all 3 payments.' }
				]
			}
		];

		const prepared = compactMessagesForPersistence(messages, { maxToolChars: 500 });
		expect(prepared).toHaveLength(2);
		expect(prepared[0].position).toBe(0);
		expect(prepared[1].position).toBe(1);
		const parts = prepared[1].parts as Array<Record<string, unknown>>;
		// Preserves data-spec so charts/cards still render when reopening the thread
		expect(parts.some((p) => p.type === 'data-spec')).toBe(true);
		const toolOut = parts[0].output as {
			content: Array<{ text: string }>;
			structuredContent?: unknown;
		};
		expect(toolOut.structuredContent).toBeUndefined();
		expect(toolOut.content[0].text).toContain('[truncated');
	});

	it('chunks persistable messages into byte-bounded batches preserving positions', () => {
		const records = Array.from({ length: 6 }, (_, i) => ({
			id: `m-${i}`,
			role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
			parts: [{ type: 'text', text: 'a'.repeat(4000) }],
			position: i + 10
		}));

		const batches = chunkMessagesForPersistence(records, 10_000);
		expect(batches.length).toBeGreaterThan(1);
		const flattened = batches.flat();
		expect(flattened).toHaveLength(6);
		expect(flattened.map((m) => m.position)).toEqual([10, 11, 12, 13, 14, 15]);
	});
});
