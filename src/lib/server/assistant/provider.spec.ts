import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockPrivateEnv: Record<string, string | undefined> = {};
const mockPublicEnv: Record<string, string | undefined> = {
	PUBLIC_SUPABASE_URL: 'https://proj.supabase.co',
	PUBLIC_SUPABASE_ANON_KEY: 'anon-key-123'
};

vi.mock('$env/dynamic/private', () => ({ env: mockPrivateEnv }));
vi.mock('$env/dynamic/public', () => ({ env: mockPublicEnv }));

const { AssistantConfigError, createAssistantProxyFetch, resolveOrgAiTransport } =
	await import('./provider.js');

describe('assistant server provider resolution', () => {
	beforeEach(() => {
		for (const key of Object.keys(mockPrivateEnv)) {
			delete mockPrivateEnv[key];
		}
		mockPublicEnv.PUBLIC_SUPABASE_URL = 'https://proj.supabase.co';
		mockPublicEnv.PUBLIC_SUPABASE_ANON_KEY = 'anon-key-123';
	});

	it('resolves org provider via zero-config api-v1 streaming proxy when no internal secret is set', async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify({
					data: {
						provider: 'openrouter',
						model: 'anthropic/claude-sonnet-4',
						role: 'billing',
						stub_mode: false
					}
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);

		const transport = await resolveOrgAiTransport({
			accessToken: 'user-jwt-abc',
			orgId: 'org-1',
			fetchImpl
		});

		expect(fetchImpl).toHaveBeenCalledTimes(1);
		const [calledUrl, calledInit] = fetchImpl.mock.calls[0]!;
		expect(calledUrl).toBe('https://proj.supabase.co/functions/v1/api-v1/assistant/provider');
		const headers = new Headers(calledInit?.headers);
		expect(headers.get('authorization')).toBe('Bearer user-jwt-abc');
		expect(headers.get('x-org-id')).toBe('org-1');
		expect(headers.get('apikey')).toBe('anon-key-123');

		expect(transport).toMatchObject({
			mode: 'proxy',
			provider: 'openrouter',
			model: 'anthropic/claude-sonnet-4',
			baseURL: 'https://proj.supabase.co/functions/v1/api-v1/assistant/llm/openrouter',
			stubMode: false,
			verifiedRole: 'billing'
		});
	});

	it('strips dummy provider headers and injects Supabase JWT + org headers in proxy fetch', async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status: 200 }));
		const proxyFetch = createAssistantProxyFetch({
			accessToken: 'user-jwt-xyz',
			orgId: 'org-42',
			anonKey: 'anon-42',
			fetchImpl
		});

		await proxyFetch(
			'https://proj.supabase.co/functions/v1/api-v1/assistant/llm/anthropic/messages',
			{
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					'x-api-key': 'proxy',
					'x-goog-api-key': 'proxy',
					'anthropic-version': '2023-06-01',
					authorization: 'Bearer proxy'
				},
				body: '{}'
			}
		);

		const [, init] = fetchImpl.mock.calls[0]!;
		const headers = new Headers(init?.headers);
		expect(headers.get('x-api-key')).toBeNull();
		expect(headers.get('x-goog-api-key')).toBeNull();
		expect(headers.get('authorization')).toBe('Bearer user-jwt-xyz');
		expect(headers.get('x-org-id')).toBe('org-42');
		expect(headers.get('apikey')).toBe('anon-42');
		expect(headers.get('anthropic-version')).toBe('2023-06-01');
	});

	it('throws 409 AI_PROVIDER_NOT_CONFIGURED when api-v1 reports no active org integration and no env fallback exists', async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify({
					error: { code: 'CONFLICT', message: 'No active AI integration is connected' }
				}),
				{ status: 409, headers: { 'content-type': 'application/json' } }
			)
		);

		await expect(
			resolveOrgAiTransport({ accessToken: 'jwt', orgId: 'org-1', fetchImpl })
		).rejects.toMatchObject({
			status: 409,
			code: 'AI_PROVIDER_NOT_CONFIGURED'
		});
	});

	it('falls back to ASSISTANT_AI_API_KEY env var when org has no active integration', async () => {
		mockPrivateEnv.ASSISTANT_AI_PROVIDER = 'openrouter';
		mockPrivateEnv.ASSISTANT_AI_API_KEY = 'sk-or-live-12345678';
		mockPrivateEnv.ASSISTANT_AI_MODEL = 'openai/gpt-4o-mini';

		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockResolvedValue(
				new Response(JSON.stringify({ error: { code: 'CONFLICT' } }), { status: 409 })
			);

		const transport = await resolveOrgAiTransport({
			accessToken: 'jwt',
			orgId: 'org-1',
			fetchImpl
		});

		expect(transport).toEqual({
			mode: 'direct',
			provider: 'openrouter',
			model: 'openai/gpt-4o-mini',
			apiKey: 'sk-or-live-12345678'
		});
	});

	it('surfaces a clear 502 error when api-v1 is missing the /assistant/provider route', async () => {
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockResolvedValue(
				new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
			);

		try {
			await resolveOrgAiTransport({ accessToken: 'jwt', orgId: 'org-1', fetchImpl });
			expect.fail('Expected AssistantConfigError');
		} catch (err) {
			expect(err).toBeInstanceOf(AssistantConfigError);
			expect((err as InstanceType<typeof AssistantConfigError>).status).toBe(502);
			expect((err as InstanceType<typeof AssistantConfigError>).code).toBe(
				'ASSISTANT_BACKEND_UPDATE_REQUIRED'
			);
		}
	});

	it('forwards agent email and internal member email context from /assistant/provider', async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify({
					data: {
						provider: 'openrouter',
						model: 'deepseek/deepseek-chat',
						role: 'admin',
						agent_email_configured: true,
						agent_email_address: 'assistant@acme.test',
						current_user_email: 'joe@acme.test',
						internal_member_emails: ['joe@acme.test', 'sarah@acme.test'],
						org_profile: {
							legal_name: 'Acme Holdings Ltd',
							website_url: 'https://acme.test',
							phone: '+44 20 7946 0000',
							billing_email: 'accounts@acme.test',
							address: '12 Harbour Rd, London, E1 6AN, GB',
							country_code: 'GB',
							business_summary: 'Boutique data engineering consultancy.'
						}
					}
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);

		const transport = await resolveOrgAiTransport({
			accessToken: 'jwt',
			orgId: 'org-1',
			fetchImpl
		});

		expect(transport.mode).toBe('proxy');
		expect(transport.agentEmailConfigured).toBe(true);
		expect(transport.agentEmailAddress).toBe('assistant@acme.test');
		expect(transport.currentUserEmail).toBe('joe@acme.test');
		expect(transport.internalMemberEmails).toEqual(['joe@acme.test', 'sarah@acme.test']);
		expect(transport.orgProfile).toEqual({
			legalName: 'Acme Holdings Ltd',
			websiteUrl: 'https://acme.test',
			phone: '+44 20 7946 0000',
			billingEmail: 'accounts@acme.test',
			address: '12 Harbour Rd, London, E1 6AN, GB',
			countryCode: 'GB',
			businessSummary: 'Boutique data engineering consultancy.'
		});
	});
});
