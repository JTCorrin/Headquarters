import { describe, expect, it } from 'vitest';
import { parseAllowSignups, parseAuthMode, readPublicAuthConfig } from './config.js';

describe('public auth config', () => {
	it('defaults to signups enabled and both password + magic link', () => {
		expect(readPublicAuthConfig({})).toEqual({
			allowSignups: true,
			authMode: 'both',
			allowPassword: true,
			allowMagicLink: true
		});
	});

	it('disables signups for falsey flag strings', () => {
		for (const raw of ['false', 'FALSE', ' 0 ', 'no', 'off']) {
			expect(parseAllowSignups(raw)).toBe(false);
		}
		for (const raw of [undefined, null, '', 'true', '1', 'yes']) {
			expect(parseAllowSignups(raw)).toBe(true);
		}
	});

	it('parses magic_link and password auth modes', () => {
		expect(parseAuthMode('magic_link')).toBe('magic_link');
		expect(parseAuthMode('magic-link')).toBe('magic_link');
		expect(parseAuthMode('MAGICLINK')).toBe('magic_link');
		expect(parseAuthMode('password')).toBe('password');
		expect(parseAuthMode('both')).toBe('both');
		expect(parseAuthMode('unknown')).toBe('both');
	});

	it('computes allowPassword and allowMagicLink flags from mode', () => {
		expect(
			readPublicAuthConfig({ PUBLIC_ALLOW_SIGNUPS: 'false', PUBLIC_AUTH_MODE: 'magic_link' })
		).toEqual({
			allowSignups: false,
			authMode: 'magic_link',
			allowPassword: false,
			allowMagicLink: true
		});

		expect(readPublicAuthConfig({ PUBLIC_AUTH_MODE: 'password' })).toEqual({
			allowSignups: true,
			authMode: 'password',
			allowPassword: true,
			allowMagicLink: false
		});
	});
});
