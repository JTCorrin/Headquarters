import { expect, it } from 'vitest';
import { GET } from './+server.js';

it('returns 200 ok with no-store caching', async () => {
	const response = await GET({} as never);
	expect(response.status).toBe(200);
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(await response.json()).toEqual({ ok: true });
});
