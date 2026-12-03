import { expect, it } from 'vitest';
import { load } from './+layout.server.js';

const event = (
	path: string,
	user: object | null = { id: 'member-1' },
	supabase: object | null = {}
) => ({
	url: new URL(path, 'https://app.example.test'),
	locals: {
		supabase,
		getValidatedSession: async () => ({ session: user ? {} : null, user })
	}
});

it('authenticated users can access CRM routes directly', async () => {
	const result = await load(event('/contacts') as never);
	expect(result).toHaveProperty('authEnabled', true);
	expect(result).toHaveProperty('user.id', 'member-1');
});

it('anonymous users are redirected to login with next path preserved', async () => {
	await expect(load(event('/contacts?view=all', null) as never)).rejects.toMatchObject({
		status: 303,
		location: '/login?next=%2Fcontacts%3Fview%3Dall'
	});
});

it('auth-public routes stay reachable without a session', async () => {
	const result = await load(event('/signup', null) as never);
	expect(result).toHaveProperty('authEnabled', true);
	expect(result).toHaveProperty('user', null);
});

it('passes through when Supabase auth is not configured', async () => {
	const result = await load(event('/contacts', null, null) as never);
	expect(result).toHaveProperty('authEnabled', false);
	expect(result).toHaveProperty('user', null);
});
