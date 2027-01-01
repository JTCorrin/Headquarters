import '../../../routes/layout.css';
import { it, expect } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import MoneySummary from './money-summary.svelte';
import type { InvoiceItem } from '$lib/crm/client-money-tab.js';

it('keeps voids separate and shows partial balances at both widths', async () => {
	const invoice: InvoiceItem = {
		kind: 'invoice',
		id: '1',
		label: 'INV-0102',
		group: 'overdue',
		status: 'Overdue',
		amount: '£1,500.00',
		paidCents: 50000,
		balanceCents: 100000,
		currency: 'GBP',
		date: '5 Mar 2026',
		due: '5 Apr 2026',
		href: '/invoices/1',
		payments: [{ label: '10 Mar 2026 · Bank · Retainer', amount: '£500.00' }]
	};
	await page.viewport(1000, 600);
	render(MoneySummary, {
		items: [
			invoice,
			{
				...invoice,
				id: '2',
				label: 'INV-0103',
				status: 'Sent',
				group: 'open',
				paidCents: 0,
				balanceCents: 150000,
				payments: [],
				href: '/invoices/2'
			},
			{
				...invoice,
				id: '3',
				label: 'INV-0101',
				status: 'Paid',
				group: 'paid',
				paidCents: 150000,
				balanceCents: 0,
				href: '/invoices/3'
			},
			{
				...invoice,
				id: '4',
				label: 'INV-0104',
				status: 'Void',
				group: 'void',
				voidReason: 'Duplicate',
				payments: [],
				href: '/invoices/4'
			},
			{
				kind: 'payment',
				id: '5',
				label: 'Bank',
				status: 'Allocated',
				date: '10 Mar 2026',
				amount: '£500.00',
				invoices: []
			},
			{
				kind: 'quote',
				id: '6',
				label: 'Quote',
				status: 'Accepted',
				date: '1 Feb 2026',
				amount: '£500.00'
			}
		]
	});
	await expect.element(page.getByText('£2,500.00')).toBeVisible();
	await expect.element(page.getByRole('row', { name: /INV-0102/ })).toHaveTextContent('£1,000.00');
	await page.viewport(390, 760);
	await expect
		.element(page.getByRole('row', { name: /INV-0102/ }))
		.toHaveTextContent('Paid £500.00');
	await page.getByRole('tab', { name: /Voided/ }).click();
	await expect.element(page.getByText('Duplicate')).toBeVisible();
});
