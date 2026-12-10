import { redirect } from '@sveltejs/kit';
import type { EmailOtpType } from '@supabase/supabase-js';
import { safeNextPath } from '$lib/auth/redirect.js';
import type { RequestHandler } from './$types.js';

const EMAIL_OTP_TYPES = new Set<EmailOtpType>([
	'signup',
	'invite',
	'magiclink',
	'recovery',
	'email_change',
	'email'
]);

function parseEmailOtpType(raw: string | null): EmailOtpType | null {
	if (!raw) return null;
	const trimmed = raw.trim() as EmailOtpType;
	return EMAIL_OTP_TYPES.has(trimmed) ? trimmed : null;
}

function loginErrorRedirect(message: string, next: string): never {
	const params = new URLSearchParams({ error: message });
	if (next !== '/') params.set('next', next);
	redirect(303, `/login?${params.toString()}`);
}

export const GET: RequestHandler = async ({ locals, url }) => {
	const code = url.searchParams.get('code')?.trim() || null;
	const tokenHash = url.searchParams.get('token_hash')?.trim() || null;
	const otpType = parseEmailOtpType(url.searchParams.get('type'));
	const next = safeNextPath(url.searchParams.get('next'));

	if (!locals.supabase) {
		loginErrorRedirect('The authentication link is invalid or expired.', next);
	}

	if (code) {
		const { error } = await locals.supabase.auth.exchangeCodeForSession(code);
		if (error) {
			loginErrorRedirect('Could not complete authentication. Try again.', next);
		}
		redirect(303, next);
	}

	if (tokenHash && otpType) {
		const { error } = await locals.supabase.auth.verifyOtp({
			token_hash: tokenHash,
			type: otpType
		});
		if (error) {
			loginErrorRedirect('The authentication link is invalid or expired. Request a new one.', next);
		}
		redirect(303, next);
	}

	loginErrorRedirect('The authentication link is invalid or expired.', next);
};
