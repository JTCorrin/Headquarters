import { redirect } from '@sveltejs/kit';
import { env as publicEnv } from '$env/dynamic/public';
import { readPublicAuthConfig, safeNextPath } from '$lib/auth/index.js';
import type { PageServerLoad } from './$types.js';

export const load: PageServerLoad = async ({ url }) => {
	const config = readPublicAuthConfig(publicEnv);
	if (!config.allowSignups || !config.allowPassword) {
		const next = safeNextPath(url.searchParams.get('next'));
		const nextQuery = next === '/' ? '' : `?next=${encodeURIComponent(next)}`;
		redirect(303, `/login${nextQuery}`);
	}
	return {};
};
