import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import InvoiceEmailSettings from './invoice-email-settings.test-host.svelte';

describe('Invoice email settings', () => {
	it('enables replies to members independently of automatic invoice copies', async () => {
		const onAgentSave = vi.fn();
		const onInvoiceSave = vi.fn();
		render(InvoiceEmailSettings, { onAgentSave, onInvoiceSave });

		await expect
			.element(page.getByTestId('org-agent-email-section'))
			.toHaveTextContent(/only to the requesting member/);
		await page.getByTestId('org-agent-email-inbound-enabled').click();
		await page.getByTestId('org-agent-email-instructions').fill('Include the invoice number.');
		await page.getByTestId('org-agent-email-save').click();
		await expect
			.poll(() => onAgentSave.mock.calls[0]?.[0])
			.toMatchObject({
				email_address: 'assistant@org.test',
				inbound_enabled: true,
				inbound_instructions: 'Include the invoice number.'
			});
		await expect.element(page.getByTestId('org-invoice-email-copy-enabled')).not.toBeChecked();
		expect(onInvoiceSave).not.toHaveBeenCalled();
	});

	it('validates and saves accountant copy recipients only in invoice email', async () => {
		const onAgentSave = vi.fn();
		const onInvoiceSave = vi.fn();
		render(InvoiceEmailSettings, { onAgentSave, onInvoiceSave });

		await page.getByTestId('org-invoice-email-copy-enabled').click();
		await page.getByTestId('org-invoice-email-submit').click();
		await expect
			.element(page.getByTestId('org-invoice-email-copy-recipients-error'))
			.toHaveTextContent(/at least one/);
		expect(onInvoiceSave).not.toHaveBeenCalled();
		await page
			.getByTestId('org-invoice-email-copy-recipients')
			.fill('Accounts@external.test, accounts@external.test');
		await page.getByTestId('org-invoice-email-copy-subject').fill('Copy of {{invoice_number}}');
		await page.getByTestId('org-invoice-email-submit').click();
		await expect
			.poll(() => onInvoiceSave.mock.calls[0]?.[0])
			.toMatchObject({
				from_address: 'accounts@org.test',
				copy_enabled: true,
				copy_recipients: ['accounts@external.test'],
				copy_subject_template: 'Copy of {{invoice_number}}'
			});
		expect(onAgentSave).not.toHaveBeenCalled();
	});
});
