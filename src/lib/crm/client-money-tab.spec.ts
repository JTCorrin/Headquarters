import { describe, expect, it } from 'vitest';
import { createApiV1Client } from '$lib/api/v1/client.js';
import { createMockFetch } from '$lib/api/v1/mock-fetch.js';
import type { ApiInvoice, ApiPayment, ApiQuote } from '$lib/api/v1/types.js';
import {
	mergeClientMoneyItems,
	invoiceTotals,
	loadClientMoneyItems,
	toMoneySummaryItemFromInvoice,
	toMoneySummaryItemFromPayment,
	toMoneySummaryItemFromQuote
} from './client-money-tab.js';

const ORG = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const CLIENT = 'cccccccc-cccc-4ddd-8eee-ffffffffffff';

function quote(overrides: Partial<ApiQuote> = {}): ApiQuote {
	return {
		id: '11111111-1111-4111-8111-111111111111',
		org_id: ORG,
		created_at: '2026-01-01T00:00:00Z',
		updated_at: '2026-01-01T00:00:00Z',
		created_by: null,
		updated_by: null,
		deleted_at: null,
		version: 1,
		number: 'Q-0140',
		title: 'Annual',
		client_id: CLIENT,
		lead_id: null,
		contact_id: null,
		owner_membership_id: null,
		status: 'accepted',
		currency: 'GBP',
		issue_on: '2026-01-08',
		valid_until: null,
		subtotal_cents: 1800000,
		discount_cents: 0,
		tax_cents: 0,
		total_cents: 1800000,
		party_snapshot: null,
		terms: null,
		notes: null,
		internal_notes: null,
		sent_at: null,
		viewed_at: null,
		accepted_at: null,
		rejected_at: null,
		converted_invoice_id: null,
		...overrides
	};
}

function invoice(overrides: Partial<ApiInvoice> = {}): ApiInvoice {
	return {
		id: '22222222-2222-4222-8222-222222222222',
		org_id: ORG,
		created_at: '2026-02-01T00:00:00Z',
		updated_at: '2026-02-01T00:00:00Z',
		created_by: null,
		updated_by: null,
		deleted_at: null,
		version: 1,
		number: 'INV-0875',
		client_id: CLIENT,
		contact_id: null,
		quote_id: null,
		owner_membership_id: null,
		source: 'manual',
		recurring_run_id: null,
		billing_period_start: null,
		billing_period_end: null,
		status: 'paid',
		currency: 'GBP',
		issue_on: '2026-02-01',
		due_on: '2026-03-01',
		purchase_order_number: null,
		subtotal_cents: 450000,
		discount_cents: 0,
		tax_cents: 0,
		total_cents: 450000,
		paid_cents: 450000,
		balance_due_cents: 0,
		party_snapshot: null,
		payment_terms: null,
		notes: null,
		internal_notes: null,
		sent_at: null,
		viewed_at: null,
		paid_at: null,
		voided_at: null,
		void_reason: null,
		...overrides
	};
}

function payment(overrides: Partial<ApiPayment> = {}): ApiPayment {
	return {
		id: '33333333-3333-4333-8333-333333333333',
		org_id: ORG,
		created_at: '2026-02-03T00:00:00Z',
		updated_at: '2026-02-03T00:00:00Z',
		created_by: null,
		updated_by: null,
		version: 1,
		direction: 'inbound',
		client_id: CLIENT,
		vendor_id: null,
		amount_cents: 450000,
		currency: 'GBP',
		method: 'bank',
		status: 'allocated',
		occurred_on: '2026-02-03',
		reference: 'INV-0875',
		provider: null,
		provider_payment_id: null,
		notes: null,
		reverses_payment_id: null,
		completed_at: null,
		metadata: null,
		...overrides
	};
}

describe('client money tab mappers', () => {
	it('maps quote/invoice/payment rows with links for documents only', () => {
		const q = toMoneySummaryItemFromQuote(quote());
		expect(q).toMatchObject({
			kind: 'quote',
			label: 'Q-0140 · Annual',
			amount: '£18,000.00',
			status: 'Accepted',
			date: '8 Jan 2026',
			href: '/quotes/11111111-1111-4111-8111-111111111111'
		});

		const inv = toMoneySummaryItemFromInvoice(invoice());
		expect(inv).toMatchObject({
			kind: 'invoice',
			label: 'INV-0875',
			amount: '£4,500.00',
			status: 'Paid',
			href: '/invoices/22222222-2222-4222-8222-222222222222'
		});

		const pay = toMoneySummaryItemFromPayment(payment());
		expect(pay).toMatchObject({
			kind: 'payment',
			label: 'Bank · INV-0875',
			amount: '£4,500.00',
			status: 'Allocated'
		});
		expect(pay).not.toHaveProperty('href');
	});

	it('prioritises overdue and open balances by due date, excluding drafts and voids from totals', () => {
		const items = mergeClientMoneyItems(
			[],
			[
				invoice(),
				invoice({ id: 'draft', status: 'draft' }),
				invoice({ id: 'void', status: 'void' }),
				invoice({
					id: 'future',
					status: 'sent',
					currency: 'EUR',
					due_on: '2026-03-15',
					paid_cents: 0,
					balance_due_cents: 450000
				}),
				invoice({
					id: 'today',
					status: 'sent',
					due_on: '2026-03-10',
					paid_cents: 0,
					balance_due_cents: 450000
				}),
				invoice({ id: 'late', status: 'partial', paid_cents: 150000, balance_due_cents: 300000 })
			],
			[],
			new Date('2026-03-10T23:59:59Z')
		);
		const invoices = items.filter((item) => item.kind === 'invoice');
		expect(invoices.map((i) => i.id)).toEqual([
			'late',
			'today',
			'future',
			'draft',
			invoice().id,
			'void'
		]);
		expect(invoices.map((i) => i.status)).toEqual([
			'Overdue',
			'Sent',
			'Sent',
			'Draft',
			'Paid',
			'Void'
		]);
		expect(invoiceTotals(invoices)).toEqual(
			new Map([
				['GBP', { outstanding: 750000, overdue: 300000, paid: 600000 }],
				['EUR', { outstanding: 450000, overdue: 0, paid: 0 }]
			])
		);
	});

	it('matches split payments by active allocation, never by reference', () => {
		const items = mergeClientMoneyItems(
			[],
			[invoice(), invoice({ id: 'other', number: 'INV-2' })],
			[
				payment({
					reference: 'Batch',
					invoice_allocations: [
						{ invoice_id: invoice().id, amount_cents: 10000 },
						{ invoice_id: 'other', amount_cents: 440000 }
					]
				}),
				payment({ id: 'reversed', status: 'reversed', invoice_allocations: [] }),
				payment({
					id: 'undo',
					reverses_payment_id: 'reversed',
					status: 'completed',
					invoice_allocations: []
				})
			]
		);
		expect(items[0]).toMatchObject({
			payments: [{ label: '3 Feb 2026 · Bank · Batch', amount: '£100.00' }]
		});
		expect(items[2]).toMatchObject({
			invoices: [
				{ label: 'INV-0875', amount: '£100.00' },
				{ label: 'INV-2', amount: '£4,400.00' }
			]
		});
		expect(items[4]).toMatchObject({ status: 'Reversal', invoices: [] });
	});

	it('loads older outstanding invoices even when the payments request fails and quotes are restricted', async () => {
		const fetch = createMockFetch({
			'GET /api/v1/invoices': async (req) =>
				new URL(req.url).searchParams.get('cursor') === 'older'
					? {
							body: {
								data: [
									invoice({ id: 'late', status: 'sent', paid_cents: 0, balance_due_cents: 450000 })
								]
							}
						}
					: { body: { data: [invoice()], meta: { next_cursor: 'older' } } },
			'GET /api/v1/payments': async () => ({
				status: 500,
				body: { error: { message: 'unavailable' } }
			})
		});
		const api = createApiV1Client({ fetch, getOrgId: () => ORG });
		const result = await loadClientMoneyItems(api, CLIENT, undefined, { includeQuotes: false });
		expect(result.failed).toEqual(['payments']);
		expect(result.items.map((item) => item.id)).toEqual(['late', invoice().id]);
	});
});
