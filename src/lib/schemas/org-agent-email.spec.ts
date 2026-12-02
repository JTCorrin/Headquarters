import { describe, expect, it } from 'vitest';
import {
	applyOrgAgentEmailPreset,
	canMutateAgentEmail,
	emptyOrgAgentEmailFormData,
	orgAgentEmailFormSchema,
	toOrgAgentEmailPutBody
} from './org-agent-email.js';

describe('org-agent-email schema & permissions', () => {
	it('allows owners and admins to manage agent email, while blocking other roles', () => {
		expect(canMutateAgentEmail('owner')).toBe(true);
		expect(canMutateAgentEmail('admin')).toBe(true);
		expect(canMutateAgentEmail('member')).toBe(false);
		expect(canMutateAgentEmail('readonly')).toBe(false);
		expect(canMutateAgentEmail('billing')).toBe(false);
	});

	it('applies Gmail and Outlook presets to both SMTP and IMAP settings', () => {
		const base = emptyOrgAgentEmailFormData('custom');
		const gmail = applyOrgAgentEmailPreset(base, 'gmail');
		expect(gmail.smtpHost).toBe('smtp.gmail.com');
		expect(gmail.smtpPort).toBe('465');
		expect(gmail.imapHost).toBe('imap.gmail.com');
		expect(gmail.imapPort).toBe('993');

		const outlook = applyOrgAgentEmailPreset(base, 'outlook');
		expect(outlook.smtpHost).toBe('smtp-mail.outlook.com');
		expect(outlook.smtpPort).toBe('587');
		expect(outlook.smtpSecurity).toBe('starttls');
		expect(outlook.imapHost).toBe('outlook.office365.com');
	});

	it('validates SMTP-only mode and enforces IMAP host/port when inbound reactions are enabled', () => {
		const validOutboundOnly = {
			...emptyOrgAgentEmailFormData('custom'),
			emailAddress: 'agent@acme.test',
			smtpHost: 'smtp.acme.test',
			smtpPort: '465',
			smtpUsername: 'agent@acme.test',
			inboundEnabled: false
		};
		expect(orgAgentEmailFormSchema.safeParse(validOutboundOnly).success).toBe(true);

		const missingImap = {
			...validOutboundOnly,
			inboundEnabled: true,
			imapHost: '',
			imapPort: ''
		};
		const res = orgAgentEmailFormSchema.safeParse(missingImap);
		expect(res.success).toBe(false);
		if (!res.success) {
			const paths = res.error.issues.map((i) => i.path[0]);
			expect(paths).toContain('imapHost');
			expect(paths).toContain('imapPort');
		}

		const validInbound = {
			...validOutboundOnly,
			inboundEnabled: true,
			imapHost: 'imap.acme.test',
			imapPort: '993',
			syncIntervalMinutes: '10',
			inboundInstructions: 'Sign off as Headquarters Assistant.'
		};
		expect(orgAgentEmailFormSchema.safeParse(validInbound).success).toBe(true);

		const putBody = toOrgAgentEmailPutBody(validInbound);
		expect(putBody).toMatchObject({
			email_address: 'agent@acme.test',
			smtp_host: 'smtp.acme.test',
			smtp_port: 465,
			inbound_enabled: true,
			imap_host: 'imap.acme.test',
			imap_port: 993,
			sync_interval_minutes: 10,
			inbound_instructions: 'Sign off as Headquarters Assistant.'
		});
		expect('smtp_password' in putBody).toBe(false);
	});
});
