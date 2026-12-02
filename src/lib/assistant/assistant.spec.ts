import { describe, expect, it } from 'vitest';
import { assistantCatalog, buildAssistantCatalogPrompt } from './catalog.js';
import {
	approvalReasonForTool,
	extractMcpToolErrorMessage,
	isMcpToolError,
	isMutatingTool,
	labelForTool,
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

		expect(isMutatingTool('search_crm')).toBe(false);
		expect(isMutatingTool('get_dashboard_summary')).toBe(false);
		expect(isMutatingTool('list_clients')).toBe(false);
		expect(isMutatingTool('get_invoice')).toBe(false);
	});

	it('produces human-friendly labels for known and fallback tools', () => {
		expect(labelForTool('send_invoice')).toBe('Email & send invoice');
		expect(labelForTool('search_crm')).toBe('Search workspace');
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
});
