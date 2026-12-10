import { describe, expect, it, vi } from 'vitest';
import { GET } from './+server.js';

function expectRedirect(value: unknown): Promise<{ status: number; location: string }> {
	return Promise.resolve(value).then(
		() => {
			throw new Error('Expected redirect');
		},
		(thrown: unknown) => {
			const redirect = thrown as { status: number; location: string };
			return redirect;
		}
	);
}

describe('/auth/callback', () => {
	it('exchanges PKCE code for session and redirects to safe next path', async () => {
		const exchangeCodeForSession = vi.fn().mockResolvedValue({ error: null });
		const verifyOtp = vi.fn();

		const res = await expectRedirect(
			GET({
				locals: { supabase: { auth: { exchangeCodeForSession, verifyOtp } } },
				url: new URL(
					'https://hq.example.com/auth/callback?code=pkce-123&next=%2Finvite%2Faccept%3Ftoken%3Dabc'
				)
			} as never)
		);

		expect(exchangeCodeForSession).toHaveBeenCalledWith('pkce-123');
		expect(verifyOtp).not.toHaveBeenCalled();
		expect(res).toEqual({ status: 303, location: '/invite/accept?token=abc' });
	});

	it('verifies token_hash + type for magiclink and invite callbacks', async () => {
		const exchangeCodeForSession = vi.fn();
		const verifyOtp = vi.fn().mockResolvedValue({ error: null });

		const res = await expectRedirect(
			GET({
				locals: { supabase: { auth: { exchangeCodeForSession, verifyOtp } } },
				url: new URL(
					'https://hq.example.com/auth/callback?token_hash=hash_xyz&type=invite&next=%2Finvite%2Faccept%3Ftoken%3Dcrm_inv_1'
				)
			} as never)
		);

		expect(verifyOtp).toHaveBeenCalledWith({ token_hash: 'hash_xyz', type: 'invite' });
		expect(exchangeCodeForSession).not.toHaveBeenCalled();
		expect(res).toEqual({ status: 303, location: '/invite/accept?token=crm_inv_1' });
	});

	it('preserves next when token_hash verification fails so invitees can request a fresh magic link', async () => {
		const verifyOtp = vi.fn().mockResolvedValue({ error: { message: 'Token expired' } });

		const res = await expectRedirect(
			GET({
				locals: { supabase: { auth: { verifyOtp } } },
				url: new URL(
					'https://hq.example.com/auth/callback?token_hash=expired&type=magiclink&next=%2Finvite%2Faccept%3Ftoken%3Dcrm_inv_1'
				)
			} as never)
		);

		expect(res.status).toBe(303);
		const target = new URL(res.location, 'https://hq.example.com');
		expect(target.pathname).toBe('/login');
		expect(target.searchParams.get('next')).toBe('/invite/accept?token=crm_inv_1');
		expect(target.searchParams.get('error')).toContain('invalid or expired');
	});

	it('rejects unknown otp types without calling verifyOtp', async () => {
		const verifyOtp = vi.fn();

		const res = await expectRedirect(
			GET({
				locals: { supabase: { auth: { verifyOtp } } },
				url: new URL('https://hq.example.com/auth/callback?token_hash=abc&type=bogus')
			} as never)
		);

		expect(verifyOtp).not.toHaveBeenCalled();
		expect(res.status).toBe(303);
		expect(res.location).toContain('/login?error=');
	});
});
