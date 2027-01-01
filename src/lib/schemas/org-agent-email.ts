import { z } from 'zod';
import type { MembershipRole } from './organisation.js';

export const orgAgentEmailSecurityOptions = ['tls', 'starttls', 'none'] as const;
export type OrgAgentEmailSecurity = (typeof orgAgentEmailSecurityOptions)[number];

export const orgAgentEmailPresets = ['gmail', 'outlook', 'custom'] as const;
export type OrgAgentEmailPreset = (typeof orgAgentEmailPresets)[number];

const emailValidator = z.string().email().max(320);

export function canMutateAgentEmail(role: MembershipRole): boolean {
	return role === 'owner' || role === 'admin';
}

export const orgAgentEmailPresetDefaults: Record<
	OrgAgentEmailPreset,
	{
		smtpHost: string;
		smtpPort: string;
		smtpSecurity: OrgAgentEmailSecurity;
		imapHost: string;
		imapPort: string;
		imapSecurity: OrgAgentEmailSecurity;
	}
> = {
	gmail: {
		smtpHost: 'smtp.gmail.com',
		smtpPort: '465',
		smtpSecurity: 'tls',
		imapHost: 'imap.gmail.com',
		imapPort: '993',
		imapSecurity: 'tls'
	},
	outlook: {
		smtpHost: 'smtp.office365.com',
		smtpPort: '587',
		smtpSecurity: 'starttls',
		imapHost: 'outlook.office365.com',
		imapPort: '993',
		imapSecurity: 'tls'
	},
	custom: {
		smtpHost: '',
		smtpPort: '465',
		smtpSecurity: 'tls',
		imapHost: '',
		imapPort: '993',
		imapSecurity: 'tls'
	}
};

export const orgAgentEmailFormSchema = z
	.object({
		preset: z.enum(orgAgentEmailPresets),
		emailAddress: z
			.string()
			.trim()
			.min(1, 'Agent email address is required')
			.email('Enter a valid email address')
			.max(320),
		displayName: z.string().trim().max(120),
		replyTo: z
			.string()
			.trim()
			.max(320)
			.refine((v) => v.length === 0 || emailValidator.safeParse(v).success, {
				message: 'Enter a valid reply-to address'
			}),
		smtpHost: z.string().trim().min(1, 'SMTP host is required').max(255),
		smtpPort: z
			.string()
			.trim()
			.regex(/^\d+$/, 'SMTP port must be a number')
			.refine((v) => {
				const n = Number(v);
				return n >= 1 && n <= 65535;
			}, 'SMTP port must be 1–65535'),
		smtpSecurity: z.enum(orgAgentEmailSecurityOptions),
		smtpUsername: z.string().trim().min(1, 'SMTP username is required').max(320),
		smtpPassword: z.string().max(512),
		inboundEnabled: z.boolean(),
		imapHost: z.string().trim().max(255),
		imapPort: z.string().trim(),
		imapSecurity: z.enum(orgAgentEmailSecurityOptions),
		imapUsername: z.string().trim().max(320),
		imapPassword: z.string().max(512),
		syncIntervalMinutes: z
			.string()
			.trim()
			.regex(/^\d+$/, 'Poll interval must be a whole number')
			.refine((v) => {
				const n = Number(v);
				return n >= 1 && n <= 60;
			}, 'Poll interval must be 1–60 minutes'),
		inboundInstructions: z.string().trim().max(2000)
	})
	.superRefine((data, ctx) => {
		if (data.inboundEnabled) {
			if (!data.imapHost.trim()) {
				ctx.addIssue({
					code: 'custom',
					path: ['imapHost'],
					message: 'IMAP host is required when incoming email reactions are enabled'
				});
			}
			const portNum = Number(data.imapPort.trim());
			if (!/^\d+$/.test(data.imapPort.trim()) || !(portNum >= 1 && portNum <= 65535)) {
				ctx.addIssue({
					code: 'custom',
					path: ['imapPort'],
					message: 'IMAP port must be 1–65535'
				});
			}
		} else if (data.imapPort.trim().length > 0) {
			const portNum = Number(data.imapPort.trim());
			if (!/^\d+$/.test(data.imapPort.trim()) || !(portNum >= 1 && portNum <= 65535)) {
				ctx.addIssue({
					code: 'custom',
					path: ['imapPort'],
					message: 'IMAP port must be 1–65535'
				});
			}
		}
	});

export type OrgAgentEmailFormData = z.infer<typeof orgAgentEmailFormSchema>;

export interface OrgAgentEmailAccountResource {
	id: string;
	org_id: string;
	email_address: string;
	display_name: string | null;
	reply_to: string | null;
	auth_mode?: 'password' | 'oauth';
	oauth_provider?: 'microsoft' | 'google' | null;
	smtp_host: string;
	smtp_port: number;
	smtp_security: OrgAgentEmailSecurity;
	smtp_username: string;
	smtp_credentials_configured: boolean;
	inbound_enabled: boolean;
	imap_host: string | null;
	imap_port: number | null;
	imap_security: OrgAgentEmailSecurity;
	imap_username: string | null;
	imap_credentials_configured: boolean;
	imap_has_separate_password: boolean;
	sync_interval_minutes: number;
	inbound_instructions: string | null;
	status: 'pending' | 'active' | 'error' | 'disabled';
	last_tested_at: string | null;
	last_error_code: string | null;
	last_error_message: string | null;
	credentials_updated_at: string | null;
	last_synced_at: string | null;
	last_sync_error_code: string | null;
	last_sync_error_message: string | null;
	version: number;
}

export interface OrgAgentEmailRunResource {
	id: string;
	org_id: string;
	account_id: string;
	direction: 'inbound' | 'outbound';
	sender_email: string | null;
	recipient_emails: string[];
	matched_membership_id: string | null;
	matched_role: string | null;
	subject: string | null;
	status:
		| 'processing'
		| 'replied'
		| 'sent'
		| 'ignored'
		| 'failed'
		| 'pending_review'
		| 'denied'
		| 'sending'
		| 'delivery_unknown';
	ignore_reason: string | null;
	tool_calls_used: string[];
	blocked_tools: string[];
	assistant_thread_id: string | null;
	error_message: string | null;
	created_at: string;
	completed_at: string | null;
}

export interface OrgAgentEmailActionFeedback {
	ok: boolean;
	message: string;
}

export function detectOrgAgentEmailPreset(smtpHost: string): OrgAgentEmailPreset {
	const host = smtpHost.trim().toLowerCase();
	if (host === 'smtp.gmail.com') return 'gmail';
	if (host === 'smtp-mail.outlook.com' || host === 'smtp.office365.com') return 'outlook';
	return 'custom';
}

export function applyOrgAgentEmailPreset(
	current: OrgAgentEmailFormData,
	preset: OrgAgentEmailPreset
): OrgAgentEmailFormData {
	const defaults = orgAgentEmailPresetDefaults[preset];
	if (preset === 'custom') {
		return { ...current, preset };
	}
	return {
		...current,
		preset,
		smtpHost: defaults.smtpHost,
		smtpPort: defaults.smtpPort,
		smtpSecurity: defaults.smtpSecurity,
		imapHost: defaults.imapHost,
		imapPort: defaults.imapPort,
		imapSecurity: defaults.imapSecurity
	};
}

export function emptyOrgAgentEmailFormData(
	preset: OrgAgentEmailPreset = 'custom'
): OrgAgentEmailFormData {
	const defaults = orgAgentEmailPresetDefaults[preset];
	return {
		preset,
		emailAddress: '',
		displayName: 'Headquarters Assistant',
		replyTo: '',
		smtpHost: defaults.smtpHost,
		smtpPort: defaults.smtpPort,
		smtpSecurity: defaults.smtpSecurity,
		smtpUsername: '',
		smtpPassword: '',
		inboundEnabled: false,
		imapHost: defaults.imapHost,
		imapPort: defaults.imapPort,
		imapSecurity: defaults.imapSecurity,
		imapUsername: '',
		imapPassword: '',
		syncIntervalMinutes: '5',
		inboundInstructions: ''
	};
}

export function orgAgentEmailFormFromResource(
	account: OrgAgentEmailAccountResource | null
): OrgAgentEmailFormData {
	if (!account) return emptyOrgAgentEmailFormData('custom');
	return {
		preset: detectOrgAgentEmailPreset(account.smtp_host),
		emailAddress: account.email_address,
		displayName: account.display_name ?? '',
		replyTo: account.reply_to ?? '',
		smtpHost: account.smtp_host,
		smtpPort: String(account.smtp_port),
		smtpSecurity: account.smtp_security,
		smtpUsername: account.smtp_username,
		smtpPassword: '',
		inboundEnabled: account.inbound_enabled,
		imapHost: account.imap_host ?? '',
		imapPort: account.imap_port != null ? String(account.imap_port) : '993',
		imapSecurity: account.imap_security ?? 'tls',
		imapUsername: account.imap_username ?? '',
		imapPassword: '',
		syncIntervalMinutes: String(account.sync_interval_minutes ?? 5),
		inboundInstructions: account.inbound_instructions ?? ''
	};
}

export function toOrgAgentEmailPutBody(data: OrgAgentEmailFormData) {
	const imapPortTrimmed = data.imapPort.trim();
	const imapPort = imapPortTrimmed ? Number(imapPortTrimmed) : null;
	return {
		email_address: data.emailAddress.trim(),
		display_name: data.displayName.trim() || null,
		reply_to: data.replyTo.trim() || null,
		smtp_host: data.smtpHost.trim(),
		smtp_port: Number(data.smtpPort.trim()),
		smtp_security: data.smtpSecurity,
		smtp_username: data.smtpUsername.trim(),
		...(data.smtpPassword.length > 0 ? { smtp_password: data.smtpPassword } : {}),
		inbound_enabled: data.inboundEnabled,
		imap_host: data.imapHost.trim() || null,
		imap_port: imapPort,
		imap_security: data.imapSecurity,
		imap_username: data.imapUsername.trim() || null,
		...(data.imapPassword.length > 0 ? { imap_password: data.imapPassword } : {}),
		sync_interval_minutes: Number(data.syncIntervalMinutes.trim()),
		inbound_instructions: data.inboundInstructions.trim() || null
	};
}
