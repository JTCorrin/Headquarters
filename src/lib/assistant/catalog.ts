import { defineCatalog } from '@json-render/core';
import { schema } from '@json-render/svelte/schema';
import { z } from 'zod';

const toneSchema = z.enum(['default', 'positive', 'warning', 'destructive', 'info']);

const tableColumnSchema = z.object({
	key: z.string(),
	label: z.string(),
	format: z.enum(['text', 'currency', 'number', 'date', 'status', 'link']).optional(),
	align: z.enum(['left', 'right']).optional(),
	hrefKey: z
		.string()
		.optional()
		.describe(
			'Row field containing a relative app link (e.g. "/invoices/uuid") when format is link'
		)
});

const chartSeriesSchema = z.object({
	key: z.string().describe('Numeric property name in each data point object'),
	label: z.string(),
	colorToken: z.enum(['chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5']).optional()
});

const entityFieldSchema = z.object({
	label: z.string(),
	value: z.string()
});

const entityActionSchema = z.object({
	label: z.string(),
	variant: z.enum(['default', 'outline', 'secondary', 'ghost']).optional(),
	action: z.enum(['ask_ai', 'navigate', 'open_url']),
	prompt: z.string().optional(),
	href: z.string().optional()
});

export const assistantCatalog = defineCatalog(schema, {
	components: {
		Stack: {
			props: z.object({
				direction: z.enum(['vertical', 'horizontal']).optional(),
				gap: z.enum(['sm', 'md', 'lg']).optional()
			}),
			slots: ['default'],
			description:
				'Flex layout container for arranging child components vertically or horizontally.'
		},
		Grid: {
			props: z.object({
				columns: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
				gap: z.enum(['sm', 'md', 'lg']).optional()
			}),
			slots: ['default'],
			description:
				'Responsive grid container (1–4 columns) for MetricCards, EntityCards, or charts.'
		},
		Card: {
			props: z.object({
				title: z.string().optional(),
				subtitle: z.string().optional(),
				badge: z.string().optional()
			}),
			slots: ['default'],
			description:
				'Rounded surface container with optional header title, subtitle, and status badge.'
		},
		MetricCard: {
			props: z.object({
				label: z.string(),
				value: z.string().describe('Formatted value such as "£12,450" or "14"'),
				hint: z.string().optional(),
				tone: toneSchema.optional()
			}),
			description:
				'KPI stat tile for displaying a single headline number, formatted currency, or count.'
		},
		AlertBanner: {
			props: z.object({
				title: z.string(),
				message: z.string(),
				tone: toneSchema.optional()
			}),
			description: 'Highlighted callout banner for warnings, overdue alerts, or confirmations.'
		},
		EntityCard: {
			props: z.object({
				entityType: z.enum([
					'client',
					'contact',
					'lead',
					'invoice',
					'quote',
					'bill',
					'project',
					'meeting',
					'task',
					'product',
					'vendor',
					'note',
					'email',
					'campaign'
				]),
				title: z.string(),
				subtitle: z.string().optional(),
				status: z.string().optional(),
				href: z
					.string()
					.optional()
					.describe('Relative app route like "/invoices/<id>" or "/clients/<id>"'),
				fields: z.array(entityFieldSchema).optional(),
				actions: z.array(entityActionSchema).optional()
			}),
			description:
				'Rich CRM record card showing title, status badge, key-value metadata fields, deep link, and quick follow-up action buttons.'
		},
		DataTable: {
			props: z.object({
				title: z.string().optional(),
				subtitle: z.string().optional(),
				columns: z.array(tableColumnSchema).min(1),
				rows: z.array(z.record(z.string(), z.unknown())),
				currency: z
					.string()
					.optional()
					.describe('ISO currency code like GBP or USD for currency columns'),
				emptyMessage: z.string().optional()
			}),
			description:
				'Sortable CRM data table with currency/date/status/link formatting. Ideal for lists of invoices, clients, contacts, leads, bills, tasks, products, or payments.'
		},
		TaskChecklist: {
			props: z.object({
				title: z.string().optional(),
				items: z.array(
					z.object({
						id: z.string(),
						version: z.number().int().optional(),
						title: z.string(),
						done: z.boolean(),
						dueLabel: z.string().optional(),
						priority: z.string().optional(),
						relatedTo: z.string().optional()
					})
				)
			}),
			description:
				'Interactive task checklist where the user can directly check/uncheck tasks to mark them done or open.'
		},
		TimelineFeed: {
			props: z.object({
				title: z.string().optional(),
				items: z.array(
					z.object({
						title: z.string(),
						detail: z.string().optional(),
						when: z.string().optional(),
						kind: z.string().optional()
					})
				)
			}),
			description: 'Compact chronological feed of activity, notes, meetings, or emails.'
		},
		BarChart: {
			props: z.object({
				title: z.string(),
				subtitle: z.string().optional(),
				xKey: z.string().describe('Category label property in each data row'),
				series: z.array(chartSeriesSchema).min(1),
				data: z.array(z.record(z.string(), z.unknown())),
				layout: z.enum(['grouped', 'stacked']).optional(),
				valuePrefix: z.string().optional().describe('Optional prefix such as "£" or "$"'),
				valueSuffix: z.string().optional()
			}),
			description:
				'Interactive bar chart (grouped or stacked) for comparisons such as AR aging, revenue by client, pipeline by stage, or monthly totals.'
		},
		LineChart: {
			props: z.object({
				title: z.string(),
				subtitle: z.string().optional(),
				xKey: z.string(),
				series: z.array(chartSeriesSchema).min(1),
				data: z.array(z.record(z.string(), z.unknown())),
				area: z.boolean().optional().describe('When true, fills subtle area under the line'),
				valuePrefix: z.string().optional(),
				valueSuffix: z.string().optional()
			}),
			description:
				'Interactive line or area trend chart for time series such as Cash vs Booked, monthly revenue, or lead volume over time.'
		},
		DonutChart: {
			props: z.object({
				title: z.string(),
				subtitle: z.string().optional(),
				data: z.array(
					z.object({
						label: z.string(),
						value: z.number(),
						display: z.string().optional()
					})
				),
				valuePrefix: z.string().optional(),
				valueSuffix: z.string().optional()
			}),
			description:
				'Interactive donut breakdown chart with legend for status distributions, revenue share by client, or expense categories.'
		},
		ActionBar: {
			props: z.object({
				actions: z.array(entityActionSchema).min(1)
			}),
			description: 'Row of quick follow-up action buttons (trigger another AI prompt or navigate).'
		}
	},
	actions: {
		ask_ai: {
			params: z.object({ prompt: z.string() }),
			description: 'Send a follow-up prompt to the AI assistant.'
		},
		navigate: {
			params: z.object({ href: z.string() }),
			description: 'Navigate to an internal CRM route (e.g. "/invoices/<id>").'
		},
		toggle_task: {
			params: z.object({
				id: z.string(),
				version: z.number().int().optional(),
				done: z.boolean()
			}),
			description: 'Toggle a CRM task between open and done.'
		},
		open_url: {
			params: z.object({ href: z.string() }),
			description: 'Open an external URL (e.g. a video meeting link) in a new tab.'
		}
	}
});

export type AssistantCatalog = typeof assistantCatalog;

export function buildAssistantCatalogPrompt(): string {
	return assistantCatalog.prompt({
		mode: 'inline',
		customRules: [
			'Always wrap JSONL UI patches inside a ```spec fenced code block so prose and UI separate cleanly.',
			'Whenever you display lists (2+ records), summaries, financials, KPIs, or trends, render them with the catalog UI components (MetricCard, DataTable, EntityCard, BarChart, LineChart, DonutChart, TaskChecklist, TimelineFeed) instead of raw Markdown tables.',
			'When you render a DataTable, EntityCard, or chart, keep your surrounding prose brief (1–3 sentences of insight or takeaway) — do NOT repeat every row in Markdown text.',
			'For single-entity lookups (e.g. a specific client, invoice, quote, project, or meeting), use EntityCard with a deep link href like "/clients/<id>", "/invoices/<id>", "/quotes/<id>", "/projects/<id>", "/meetings/<id>", "/leads/<id>", "/contacts/<id>", "/bills/<id>", "/products/<id>", "/notes/<id>", and include 1–3 helpful follow-up Action buttons.',
			'For pure conversational replies, clarifications, or simple confirmations where no structured visual adds value, reply with plain Markdown text and omit any ```spec block.',
			'Convert cent values (e.g. total_cents, balance_due_cents, value_cents) into human currency units when displaying charts or formatted strings, and use the organisation default currency unless a record specifies another currency.'
		]
	});
}
