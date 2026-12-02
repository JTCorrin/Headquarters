import { describe, expect, it } from 'vitest';
import {
	DEFAULT_COPY_BODY,
	DEFAULT_COPY_SUBJECT,
	emptyOrgInvoiceEmailFormData,
	orgInvoiceEmailFormFromResource,
	orgInvoiceEmailFormSchema,
	parseCopyRecipients,
	toOrgInvoiceEmailPutBody,
	type OrgInvoiceEmailAccountResource
} from './org-invoice-email.js';

function validBaseForm() {
	return {
		...emptyOrgInvoiceEmailFormData('custom'),
		fromAddress: 'billing@acme.test',
		username: 'billing@acme.test',
		smtpHost: 'smtp.acme.test',
		smtpPort: '465'
	};
}

describe('org-invoice-email schema & mappers', () => {
	it('parses, trims, lowercases, and deduplicates copy recipients', () => {
		expect(
			parseCopyRecipients(' Accountant@Firm.co.uk, books@firm.co.uk;\naccountant@firm.co.uk ')
		).toEqual(['accountant@firm.co.uk', 'books@firm.co.uk']);
	});

	it('requires at least one valid copy recipient when copyEnabled is true', () => {
		const parsed = orgInvoiceEmailFormSchema.safeParse({
			...validBaseForm(),
			copyEnabled: true,
			copyRecipientsText: '   '
		});
		expect(parsed.success).toBe(false);
		if (!parsed.success) {
			expect(parsed.error.issues[0]?.path).toEqual(['copyRecipientsText']);
		}
	});

	it('rejects invalid email addresses in copyRecipientsText', () => {
		const parsed = orgInvoiceEmailFormSchema.safeParse({
			...validBaseForm(),
			copyEnabled: true,
			copyRecipientsText: 'good@firm.test, not-an-email'
		});
		expect(parsed.success).toBe(false);
	});

	it('rejects more than 5 copy recipients', () => {
		const parsed = orgInvoiceEmailFormSchema.safeParse({
			...validBaseForm(),
			copyEnabled: true,
			copyRecipientsText: 'a@t.co, b@t.co, c@t.co, d@t.co, e@t.co, f@t.co'
		});
		expect(parsed.success).toBe(false);
	});

	it('maps valid form data including copy settings to PUT payload and back from resource', () => {
		const form = {
			...validBaseForm(),
			copyEnabled: true,
			copyRecipientsText: 'Accountant@Firm.Test, books@firm.test',
			copySubjectTemplate: 'Copy: {{invoice_number}}',
			copyBodyTemplate: 'Attached copy for {{client_name}}'
		};
		const parsed = orgInvoiceEmailFormSchema.parse(form);
		const putBody = toOrgInvoiceEmailPutBody(parsed);

		expect(putBody).toMatchObject({
			copy_enabled: true,
			copy_recipients: ['accountant@firm.test', 'books@firm.test'],
			copy_subject_template: 'Copy: {{invoice_number}}',
			copy_body_template: 'Attached copy for {{client_name}}'
		});

		const resource: OrgInvoiceEmailAccountResource = {
			id: '11111111-1111-4111-8111-111111111111',
			org_id: '22222222-2222-4222-8222-222222222222',
			from_address: putBody.from_address,
			from_name: null,
			reply_to: null,
			smtp_host: putBody.smtp_host,
			smtp_port: putBody.smtp_port,
			smtp_security: putBody.smtp_security,
			username: putBody.username,
			status: 'active',
			subject_template: putBody.subject_template,
			body_template: putBody.body_template,
			copy_enabled: true,
			copy_recipients: putBody.copy_recipients,
			copy_subject_template: DEFAULT_COPY_SUBJECT,
			copy_body_template: DEFAULT_COPY_BODY,
			credentials_configured: true,
			credentials_updated_at: null,
			last_tested_at: null,
			last_error_code: null,
			last_error_message: null,
			version: 1
		};
		const hydrated = orgInvoiceEmailFormFromResource(resource);
		expect(hydrated.copyEnabled).toBe(true);
		expect(hydrated.copyRecipientsText).toBe('accountant@firm.test, books@firm.test');
	});
});
