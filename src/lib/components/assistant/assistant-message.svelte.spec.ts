import { SPEC_DATA_PART_TYPE } from '@json-render/core';
import type { UIMessage } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import AssistantMessage from './assistant-message.svelte';

describe('AssistantMessage', () => {
	it('renders markdown prose together with inline json-render MetricCard, DataTable, and BarChart', async () => {
		const message: UIMessage = {
			id: 'msg-1',
			role: 'assistant',
			parts: [
				{
					type: 'text',
					text: 'Here is your **receivables snapshot**.'
				},
				{
					type: SPEC_DATA_PART_TYPE,
					data: {
						type: 'flat',
						spec: {
							root: 'root',
							elements: {
								root: {
									type: 'Stack',
									props: { direction: 'vertical', gap: 'md' },
									children: ['kpi', 'tbl', 'chart']
								},
								kpi: {
									type: 'MetricCard',
									props: { label: 'Overdue', value: '£2,400', hint: '2 invoices', tone: 'warning' }
								},
								tbl: {
									type: 'DataTable',
									props: {
										title: 'Open invoices',
										currency: 'GBP',
										columns: [
											{ key: 'number', label: 'Invoice', format: 'link', hrefKey: 'href' },
											{ key: 'client', label: 'Client' },
											{ key: 'status', label: 'Status', format: 'status' }
										],
										rows: [
											{
												number: 'INV-0042',
												href: '/invoices/11111111-2222-4333-8444-555555555555',
												client: 'Acme Studio',
												status: 'sent'
											}
										]
									}
								},
								chart: {
									type: 'BarChart',
									props: {
										title: 'AR Aging',
										xKey: 'bucket',
										valuePrefix: '£',
										series: [{ key: 'amount', label: 'Due' }],
										data: [
											{ bucket: 'Current', amount: 1200 },
											{ bucket: '30+ days', amount: 2400 }
										]
									}
								}
							}
						}
					}
				} as unknown as UIMessage['parts'][number]
			]
		};

		render(AssistantMessage, {
			message,
			actionHandlers: {},
			onNavigate: vi.fn(),
			onApproveTool: vi.fn(),
			onDenyTool: vi.fn()
		});

		await expect.element(page.getByText('receivables snapshot')).toBeVisible();
		await expect.element(page.getByTestId('assistant-genui-block')).toBeVisible();
		await expect.element(page.getByText('£2,400').first()).toBeVisible();
		await expect.element(page.getByRole('link', { name: 'INV-0042' })).toBeVisible();
		await expect.element(page.getByText('Acme Studio')).toBeVisible();
		await expect.element(page.getByRole('heading', { name: 'AR Aging' })).toBeVisible();
	});

	it('renders an inline approval card for gated tool calls and emits approve/deny decisions', async () => {
		const onApproveTool = vi.fn();
		const onDenyTool = vi.fn();

		const message: UIMessage = {
			id: 'msg-2',
			role: 'assistant',
			parts: [
				{
					type: 'dynamic-tool',
					toolName: 'send_invoice',
					toolCallId: 'call-1',
					state: 'approval-requested',
					input: { id: '11111111-2222-4333-8444-555555555555', version: 2 },
					approval: {
						id: 'apr-123',
						reason: 'Emails the invoice PDF to the client and marks it sent.'
					}
				} as unknown as UIMessage['parts'][number]
			]
		};

		render(AssistantMessage, {
			message,
			actionHandlers: {},
			onNavigate: vi.fn(),
			onApproveTool,
			onDenyTool
		});

		await expect.element(page.getByTestId('tool-approval-card')).toBeVisible();
		await expect.element(page.getByText('Approve action: Email & send invoice')).toBeVisible();

		await page.getByTestId('tool-approval-approve').click();
		expect(onApproveTool).toHaveBeenCalledWith('apr-123');

		await page.getByTestId('tool-approval-deny').click();
		expect(onDenyTool).toHaveBeenCalledWith('apr-123');
	});

	it('identifies an invoice copy and the recipient before agent email approval', async () => {
		const message: UIMessage = {
			id: 'msg-invoice-copy',
			role: 'assistant',
			parts: [
				{
					type: 'dynamic-tool',
					toolName: 'send_agent_email',
					toolCallId: 'copy-1',
					state: 'approval-requested',
					input: {
						to: ['accounts@example.test'],
						subject: 'Requested copy',
						body_text: 'Invoice attached.',
						invoice_pdf: {
							id: '11111111-2222-4333-8444-555555555555',
							number: 'INV-42',
							version: 3
						}
					},
					approval: { id: 'approve-copy' }
				} as unknown as UIMessage['parts'][number]
			]
		};
		render(AssistantMessage, {
			message,
			actionHandlers: {},
			onNavigate: vi.fn(),
			onApproveTool: vi.fn(),
			onDenyTool: vi.fn()
		});
		await expect.element(page.getByText('Emails a PDF copy of invoice INV-42')).toBeVisible();
		await expect.element(page.getByText('accounts@example.test')).toBeVisible();
	});

	it('shows a batch approve/deny bar for multiple gated tools and reads requestReason', async () => {
		const onApproveAllTools = vi.fn();
		const onDenyAllTools = vi.fn();

		const message: UIMessage = {
			id: 'msg-3',
			role: 'assistant',
			parts: [
				{
					type: 'dynamic-tool',
					toolName: 'create_payment',
					toolCallId: 'call-1',
					state: 'approval-requested',
					input: { amount_cents: 1000, currency: 'GBP' },
					approval: {
						id: 'apr-1',
						requestReason: 'Records payment #1 in your ledger.'
					}
				} as unknown as UIMessage['parts'][number],
				{
					type: 'dynamic-tool',
					toolName: 'create_payment',
					toolCallId: 'call-2',
					state: 'approval-requested',
					input: { amount_cents: 2500, currency: 'GBP' },
					approval: {
						id: 'apr-2',
						requestReason: 'Records payment #2 in your ledger.'
					}
				} as unknown as UIMessage['parts'][number]
			]
		};

		render(AssistantMessage, {
			message,
			actionHandlers: {},
			onNavigate: vi.fn(),
			onApproveTool: vi.fn(),
			onDenyTool: vi.fn(),
			onApproveAllTools,
			onDenyAllTools
		});

		await expect.element(page.getByTestId('tool-approval-batch-bar')).toBeVisible();
		await expect.element(page.getByText('2 actions require your approval')).toBeVisible();
		await expect.element(page.getByText('Records payment #1 in your ledger.')).toBeVisible();

		await page.getByTestId('tool-approval-approve-all').click();
		expect(onApproveAllTools).toHaveBeenCalledWith(['apr-1', 'apr-2']);

		await page.getByTestId('tool-approval-deny-all').click();
		expect(onDenyAllTools).toHaveBeenCalledWith(['apr-1', 'apr-2']);
	});

	it('renders MCP isError tool outputs as Failed instead of Done', async () => {
		const message: UIMessage = {
			id: 'msg-4',
			role: 'assistant',
			parts: [
				{
					type: 'dynamic-tool',
					toolName: 'create_payment',
					toolCallId: 'call-err',
					state: 'output-available',
					input: { direction: 'inbound', amount_cents: 1000 },
					output: {
						isError: true,
						structuredContent: {
							error: {
								code: 'VALIDATION_ERROR',
								message: 'Payment validation failed',
								fields: { client_id: 'Required for inbound payments' }
							}
						}
					}
				} as unknown as UIMessage['parts'][number]
			]
		};

		render(AssistantMessage, {
			message,
			actionHandlers: {},
			onNavigate: vi.fn(),
			onApproveTool: vi.fn(),
			onDenyTool: vi.fn()
		});

		const pill = page.getByTestId('tool-activity-pill');
		await expect.element(pill).toHaveAttribute('data-tool-status', 'error');
		await expect.element(page.getByText('Failed')).toBeVisible();

		await pill.click();
		await expect
			.element(page.getByTestId('tool-activity-error'))
			.toHaveTextContent('Payment validation failed (client_id: Required for inbound payments)');
	});
});
