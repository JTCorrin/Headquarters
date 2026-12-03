import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types.js';

export const GET: RequestHandler = () => {
	return json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
};
