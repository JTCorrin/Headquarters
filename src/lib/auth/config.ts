export type AuthMode = 'both' | 'magic_link' | 'password';

export interface PublicAuthConfig {
	allowSignups: boolean;
	authMode: AuthMode;
	allowPassword: boolean;
	allowMagicLink: boolean;
}

const DISABLED_VALUES = new Set(['false', '0', 'no', 'off']);

/**
 * Parse `PUBLIC_ALLOW_SIGNUPS`. Defaults to `true` so fresh self-hosted
 * installs can create their first account; set `false` once bootstrapped.
 */
export function parseAllowSignups(raw: string | null | undefined): boolean {
	const normalized = raw?.trim().toLowerCase();
	if (!normalized) return true;
	return !DISABLED_VALUES.has(normalized);
}

/**
 * Parse `PUBLIC_AUTH_MODE`.
 * - `both` (default): email+password and magic link
 * - `magic_link`: passwordless magic link only (requires GoTrue SMTP)
 * - `password`: email+password only
 */
export function parseAuthMode(raw: string | null | undefined): AuthMode {
	const normalized = raw?.trim().toLowerCase();
	if (normalized === 'magic_link' || normalized === 'magic-link' || normalized === 'magiclink') {
		return 'magic_link';
	}
	if (normalized === 'password') {
		return 'password';
	}
	return 'both';
}

export function readPublicAuthConfig(
	source: { PUBLIC_ALLOW_SIGNUPS?: string; PUBLIC_AUTH_MODE?: string } = {}
): PublicAuthConfig {
	const allowSignups = parseAllowSignups(source.PUBLIC_ALLOW_SIGNUPS);
	const authMode = parseAuthMode(source.PUBLIC_AUTH_MODE);
	return {
		allowSignups,
		authMode,
		allowPassword: authMode !== 'magic_link',
		allowMagicLink: authMode !== 'password'
	};
}
