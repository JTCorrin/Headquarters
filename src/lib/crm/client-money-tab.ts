import type { ApiV1Client } from '$lib/api/v1/client.js';
import {
	invoiceStatusLabel,
	isDueOnBeforeToday,
	paymentMethodLabel,
	paymentStatusLabel,
	quoteStatusLabel
} from '$lib/api/v1/mappers.js';
import type { ApiEnvelope, ApiInvoice, ApiPayment, ApiQuote } from '$lib/api/v1/types.js';
import { formatDashboardMoney as formatMoney } from './dashboard-money.js';

const dateFormat = new Intl.DateTimeFormat('en-GB', {
	day: 'numeric',
	month: 'short',
	year: 'numeric',
	timeZone: 'UTC'
});

function formatDate(iso: string): string {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? iso : dateFormat.format(date);
}

type Allocation = {
	label: string;
	amount: string;
	href?: `/invoices/${string}` | `/quotes/${string}`;
};
type BaseItem = {
	id: string;
	label: string;
	amount: string;
	status: string;
	date: string;
	href?: `/invoices/${string}` | `/quotes/${string}`;
};

const priority = { overdue: 0, open: 1, draft: 2, paid: 3, void: 4 };

export type InvoiceItem = BaseItem & {
	kind: 'invoice';
	group: keyof typeof priority;
	due: string;
	currency: string;
	paidCents: number;
	balanceCents: number;
	payments: Allocation[];
	voidReason?: string | null;
};

export type MoneySummaryItem =
	| InvoiceItem
	| (BaseItem & { kind: 'payment'; invoices: Allocation[] })
	| (BaseItem & { kind: 'quote' });

export function toMoneySummaryItemFromQuote(quote: ApiQuote) {
	const title = quote.title?.trim();
	return {
		id: quote.id,
		kind: 'quote' as const,
		label: title ? `${quote.number} · ${title}` : quote.number,
		amount: formatMoney(quote.total_cents, quote.currency),
		status: quoteStatusLabel(quote.status),
		date: formatDate(quote.issue_on),
		href: `/quotes/${quote.id}` as const,
		sortKey: quote.issue_on || quote.created_at
	};
}

export function toMoneySummaryItemFromInvoice(
	invoice: ApiInvoice,
	now = new Date()
): InvoiceItem & { sortKey: string } {
	const group =
		invoice.status === 'sent' || invoice.status === 'partial'
			? invoice.balance_due_cents > 0 && isDueOnBeforeToday(invoice.due_on, now)
				? 'overdue'
				: 'open'
			: invoice.status;
	return {
		id: invoice.id,
		kind: 'invoice',
		label: invoice.number,
		amount: formatMoney(invoice.total_cents, invoice.currency),
		status:
			group === 'overdue'
				? 'Overdue'
				: invoice.status === 'partial'
					? 'Part paid'
					: invoiceStatusLabel(invoice.status),
		date: formatDate(invoice.issue_on),
		due: formatDate(invoice.due_on),
		group,
		currency: invoice.currency,
		paidCents: invoice.paid_cents,
		balanceCents: invoice.balance_due_cents,
		payments: [],
		voidReason: invoice.void_reason,
		href: `/invoices/${invoice.id}`,
		sortKey: group === 'open' || group === 'overdue' ? invoice.due_on : invoice.issue_on
	};
}

export function toMoneySummaryItemFromPayment(payment: ApiPayment) {
	const method = paymentMethodLabel(payment.method);
	const ref = payment.reference?.trim();
	return {
		id: payment.id,
		kind: 'payment' as const,
		label: ref ? `${method} · ${ref}` : method,
		amount: formatMoney(payment.amount_cents, payment.currency),
		status: payment.reverses_payment_id ? 'Reversal' : paymentStatusLabel(payment.status),
		date: formatDate(payment.occurred_on),
		invoices: [] as Allocation[],
		sortKey: payment.occurred_on || payment.created_at
	};
}

export function mergeClientMoneyItems(
	quotes: ApiQuote[],
	invoices: ApiInvoice[],
	payments: ApiPayment[],
	now = new Date()
): MoneySummaryItem[] {
	const invoiceRows = invoices.map((invoice) => toMoneySummaryItemFromInvoice(invoice, now));
	const byId = new Map(invoiceRows.map((item) => [item.id, item]));
	const receipts = payments.map((payment) => {
		const row = toMoneySummaryItemFromPayment(payment);
		for (const allocation of payment.invoice_allocations ?? []) {
			const invoice = byId.get(allocation.invoice_id);
			const amount = formatMoney(allocation.amount_cents, payment.currency);
			row.invoices.push({
				label: invoice?.label ?? 'Invoice',
				href: `/invoices/${allocation.invoice_id}`,
				amount
			});
			invoice?.payments.push({ label: `${row.date} · ${row.label}`, amount });
		}
		return row;
	});
	invoiceRows.sort(
		(a, b) =>
			priority[a.group] - priority[b.group] ||
			(a.group === 'overdue' || a.group === 'open'
				? a.sortKey.localeCompare(b.sortKey)
				: b.sortKey.localeCompare(a.sortKey))
	);
	const newestFirst = (a: { sortKey: string }, b: { sortKey: string }) =>
		b.sortKey.localeCompare(a.sortKey);
	return [
		...invoiceRows,
		...receipts.sort(newestFirst),
		...quotes.map(toMoneySummaryItemFromQuote).sort(newestFirst)
	];
}

/** Count invoice balances once, regardless of how receipts are split or allocated. */
export function invoiceTotals(invoices: InvoiceItem[]) {
	const currencies = new Map<string, { outstanding: number; overdue: number; paid: number }>();
	for (const invoice of invoices) {
		if (invoice.group === 'draft' || invoice.group === 'void') continue;
		const totals = currencies.get(invoice.currency) ?? { outstanding: 0, overdue: 0, paid: 0 };
		totals.paid += invoice.paidCents;
		if (invoice.group !== 'paid') totals.outstanding += invoice.balanceCents;
		if (invoice.group === 'overdue') totals.overdue += invoice.balanceCents;
		currencies.set(invoice.currency, totals);
	}
	return currencies;
}

async function allPages<T>(load: (cursor?: string) => Promise<ApiEnvelope<T[]>>) {
	const rows: T[] = [];
	let cursor: string | undefined;
	do {
		const page = await load(cursor);
		rows.push(...page.data);
		cursor = page.meta?.next_cursor ?? undefined;
	} while (cursor);
	return rows;
}

export async function loadClientMoneyItems(
	api: ApiV1Client,
	clientId: string,
	signal?: AbortSignal,
	options?: { includeQuotes?: boolean }
) {
	const params = { client_id: clientId, limit: 200 };
	const [quotes, invoices, payments] = await Promise.allSettled([
		options?.includeQuotes === false
			? []
			: allPages((cursor) => api.quotes.list({ ...params, cursor }, signal)),
		allPages((cursor) => api.invoices.list({ ...params, cursor }, signal)),
		allPages((cursor) =>
			api.payments.list(
				{ ...params, cursor, direction: 'inbound', include_invoice_allocations: true },
				signal
			)
		)
	]);
	const failed: string[] = [];
	function rows<T>(result: PromiseSettledResult<T[]>, name: string) {
		if (result.status === 'fulfilled') return result.value;
		failed.push(name);
		return [];
	}
	const items = mergeClientMoneyItems(
		rows(quotes, 'quotes'),
		rows(invoices, 'invoices'),
		rows(payments, 'payments')
	);
	return { items, failed };
}
