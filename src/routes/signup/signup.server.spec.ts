import { afterEach, describe, expect, it, vi } from 'vitest';

const mockEnv = vi.hoisted<Record<string, string | undefined>>(() => ({}));

vi.mock('$env/dynamic/public', () => ({
	env: mockEnv
}));

import { load } from './+page.server.js';

describe('/signup server guard', () => {
	afterEach(() => {
		delete mockEnv.PUBLIC_ALLOW_SIGNUPS;
		delete mockEnv.PUBLIC_AUTH_MODE;
	});

	it('allows access by default when signups and passwords are enabled', async () => {
		await expect(load({ url: new URL('https://hq.example.com/signup') } as never)).resolves.toEqual(
			{}
		);
	});

	it('redirects to /login preserving next when PUBLIC_ALLOW_SIGNUPS=false', async () => {
		mockEnv.PUBLIC_ALLOW_SIGNUPS = 'false';

		await expect(
			load({
				url: new URL('https://hq.example.com/signup?next=%2Finvite%2Faccept%3Ftoken%3Dabc')
			} as never)
		).rejects.toEqual({
			status: 303,
			location: '/login?next=%2Finvite%2Faccept%3Ftoken%3Dabc'
		});
	});

	it('redirects to /login when PUBLIC_AUTH_MODE=magic_link', async () => {
		mockEnv.PUBLIC_AUTH_MODE = 'magic_link';

		await expect(load({ url: new URL('https://hq.example.com/signup') } as never)).rejects.toEqual({
			status: 303,
			location: '/login'
		});
	});
});
