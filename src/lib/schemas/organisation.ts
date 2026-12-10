import { z } from 'zod';

export const membershipRoles = ['owner', 'admin', 'member', 'billing', 'readonly'] as const;

export type MembershipRole = (typeof membershipRoles)[number];

export const themeOptions = ['system', 'light', 'dark'] as const;
export type ThemeOption = (typeof themeOptions)[number];

/** Personal preference: concrete theme or inherit active org default. */
export const themePreferenceOptions = [...themeOptions, 'org_default'] as const;
export type ThemePreferenceOption = (typeof themePreferenceOptions)[number];

/** True when the runtime Intl engine recognizes the zone (canonical + aliases like US/Eastern, Etc/*). */
export function isIanaTimezone(value: string): boolean {
	if (!value) return false;
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: value });
		return true;
	} catch {
		return false;
	}
}

const ianaTimezone = z
	.string()
	.trim()
	.min(1, 'Timezone is required')
	.max(64)
	.refine((value) => isIanaTimezone(value), 'Must be a valid IANA timezone');

const currencyCode = z
	.string()
	.trim()
	.regex(/^[A-Z]{3}$/, 'Use a 3-letter uppercase currency code');

const localeTag = z
	.string()
	.trim()
	.min(2, 'Locale is required')
	.max(35)
	.refine((value) => /^[A-Za-z]{2,3}([-_][A-Za-z0-9]+)*$/.test(value), 'Use a BCP 47 locale');

const countryCode = z
	.string()
	.trim()
	.regex(/^[A-Z]{2}$/, 'Use a 2-letter uppercase country code');

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function slugifyOrganisationName(name: string): string {
	return name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 63);
}

/**
 * Display names used in Superforms SPA validators.
 * Do **not** use Zod `.trim()` here — Superforms applies the schema while typing and
 * would strip a trailing space, making multi-word names impossible to enter.
 * Trim at the API mapper / server boundary instead.
 */
function requiredDisplayName(max: number) {
	return z
		.string()
		.min(1, 'Name is required')
		.max(max)
		.refine((value) => value.trim().length > 0, 'Name is required');
}

export const organisationCreateSchema = z.object({
	name: requiredDisplayName(200),
	slug: z
		.string()
		.trim()
		.min(2, 'Slug must be at least 2 characters')
		.max(63)
		.regex(slugPattern, 'Use lowercase letters, numbers, and hyphens'),
	timezone: ianaTimezone,
	currency: currencyCode,
	locale: localeTag,
	country: countryCode
});

export type OrganisationCreateSchema = typeof organisationCreateSchema;
export type OrganisationCreateData = z.infer<typeof organisationCreateSchema>;

export const organisationConfigSchema = z.object({
	name: requiredDisplayName(200),
	legalName: z.string().max(500),
	phone: z.string().max(500),
	billingEmail: z
		.string()
		.max(320)
		.refine((value) => {
			const trimmed = value.trim();
			return trimmed === '' || trimmed.includes('@');
		}, 'Must be a valid email'),
	websiteUrl: z.string().max(500),
	taxIdentifier: z.string().max(500),
	registrationNumber: z.string().max(500),
	addressLine1: z.string().max(200),
	addressLine2: z.string().max(200),
	city: z.string().max(120),
	region: z.string().max(120),
	postalCode: z.string().max(32),
	country: countryCode,
	timezone: ianaTimezone,
	currency: currencyCode,
	locale: localeTag,
	themeDefault: z.enum(themeOptions),
	businessSummary: z.string().max(4000)
});

export type OrganisationConfigSchema = typeof organisationConfigSchema;
export type OrganisationConfigData = z.infer<typeof organisationConfigSchema>;

const ratePercentString = z
	.string()
	.trim()
	.min(1, 'Rate is required')
	.refine((value) => /^\d+(\.\d{1,4})?$/.test(value), 'Use 0–100 with up to 4 decimals')
	.refine((value) => {
		const n = Number(value);
		return Number.isFinite(n) && n >= 0 && n <= 100;
	}, 'Rate must be between 0 and 100');

export const taxRateFormSchema = z
	.object({
		name: requiredDisplayName(120),
		ratePercent: ratePercentString,
		isDefault: z.enum(['true', 'false']),
		active: z.enum(['true', 'false'])
	})
	.superRefine((value, ctx) => {
		if (value.isDefault === 'true' && value.active === 'false') {
			ctx.addIssue({
				code: 'custom',
				path: ['active'],
				message: 'Default tax rate must remain active'
			});
		}
	});

export type TaxRateFormSchema = typeof taxRateFormSchema;
export type TaxRateFormData = z.infer<typeof taxRateFormSchema>;

export const profilePreferencesSchema = z.object({
	themePreference: z.enum(themePreferenceOptions)
});

export type ProfilePreferencesSchema = typeof profilePreferencesSchema;
export type ProfilePreferencesData = z.infer<typeof profilePreferencesSchema>;

export interface OrgMembershipSummary {
	org_id: string;
	org_name: string;
	org_slug: string;
	logo_url?: string | null;
	role: MembershipRole;
	/** Active membership row id for the current user in this org (from discovery). */
	membership_id?: string;
	/** Organisation default theme — used to apply appearance when personal pref is org_default. */
	theme_default: ThemeOption;
}

export interface OrganisationConfigResource {
	id: string;
	version: number;
	name: string;
	slug: string;
	legal_name: string | null;
	logo_path: string | null;
	logo_url: string | null;
	billing_email: string | null;
	phone: string | null;
	website_url: string | null;
	tax_identifier: string | null;
	registration_number: string | null;
	address_line1: string | null;
	address_line2: string | null;
	city: string | null;
	region: string | null;
	postal_code: string | null;
	timezone: string;
	default_currency: string;
	locale: string;
	country_code: string;
	theme_default: ThemeOption;
	business_summary?: string | null;
}

/** Letterhead branding for money documents (any org member). */
export interface OrganisationBrandingResource {
	id: string;
	version: number;
	name: string;
	legal_name: string | null;
	logo_path: string | null;
	logo_url: string | null;
	billing_email: string | null;
	phone: string | null;
	website_url: string | null;
	tax_identifier: string | null;
	registration_number: string | null;
	address_line1: string | null;
	address_line2: string | null;
	city: string | null;
	region: string | null;
	postal_code: string | null;
	country_code: string;
}

export interface TaxRateResource {
	id: string;
	version: number;
	name: string;
	rate_percent: number;
	is_default: boolean;
	active: boolean;
}

export interface ProfilePreferencesResource {
	theme_preference: ThemeOption | null;
}

/**
 * Org Config / Integrations settings routes — Owner only (Wave B locked #5).
 * GET `/organisation/configuration` is readable by any active membership
 * (currency/timezone/locale for Leads and other CRM pages).
 */
export function canAccessOrgConfigRoutes(role: MembershipRole): boolean {
	return role === 'owner';
}

/** Org defaults / tax / AI connect writes — Owner only. */
export function canMutateOrgConfig(role: MembershipRole): boolean {
	return role === 'owner';
}

/** Audit log view — Owner + Admin (nav matrix §8.5). */
export function canAccessAuditLog(role: MembershipRole): boolean {
	return role === 'owner' || role === 'admin';
}

/**
 * Org API keys list/create/revoke — Owner + Admin (matches MCP-Keys-BE RLS).
 * Nav matrix §8.6 create/revoke Owner-only is a known product nit; BE allows Admin.
 */
export function canAccessApiKeys(role: MembershipRole): boolean {
	return role === 'owner' || role === 'admin';
}

/** Team membership and invitation management — Owner + Admin. */
export function canManageOrganisationAccess(role: MembershipRole): boolean {
	return role === 'owner' || role === 'admin';
}

/** CRM record writes (contacts, leads, clients, templates, …) — not billing/readonly. */
export function canMutateCrmRecords(role: MembershipRole): boolean {
	return role === 'owner' || role === 'admin' || role === 'member';
}

/**
 * Personal settings (theme + Mail + Calendar) — every membership except billing.
 * Owners also use this for personal Mail/Calendar; org defaults stay under `/org/config`.
 */
export function canAccessPersonalConfig(role: MembershipRole): boolean {
	return role !== 'billing';
}

/** CRM sales, contacts, leads, work, and comms routes — excluded for Accountant / Billing. */
export function canAccessSalesAndWork(role: MembershipRole): boolean {
	return role !== 'billing';
}

/** Quotes visibility — excluded for Accountant / Billing. */
export function canAccessQuotes(role: MembershipRole): boolean {
	return role !== 'billing';
}

export function roleLabel(role: MembershipRole): string {
	switch (role) {
		case 'owner':
			return 'Owner';
		case 'admin':
			return 'Admin';
		case 'member':
			return 'Member';
		case 'billing':
			return 'Accountant / Billing';
		case 'readonly':
			return 'Read-only';
	}
}

export function roleDescription(role: MembershipRole): string {
	switch (role) {
		case 'owner':
			return 'Full organisation access, including billing, integrations, and ownership transfer.';
		case 'admin':
			return 'Full CRM access plus team, API keys, and audit log management.';
		case 'member':
			return 'Day-to-day read and write access across CRM, accounting, and comms.';
		case 'billing':
			return 'Read-only financial access (invoices, bills & receipts, payments, recurring, clients, vendors, products, tax rates) plus a private AI Assistant.';
		case 'readonly':
			return 'Read-only access across the organisation without editing records.';
	}
}
