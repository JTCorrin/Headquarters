import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import { env as privateEnv } from '$env/dynamic/private';
import { env as publicEnv } from '$env/dynamic/public';
import { resolveApiV1Upstream } from '$lib/auth/proxy.js';

export type AssistantAiProvider = 'openai' | 'anthropic' | 'google' | 'openrouter';

export interface AssistantOrgProfile {
	legalName?: string | null;
	websiteUrl?: string | null;
	phone?: string | null;
	billingEmail?: string | null;
	address?: string | null;
	countryCode?: string | null;
	businessSummary?: string | null;
}

function parseOrgProfile(raw: unknown): AssistantOrgProfile | undefined {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
	const rec = raw as Record<string, unknown>;
	const clean = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
	const profile: AssistantOrgProfile = {
		legalName: clean(rec.legal_name),
		websiteUrl: clean(rec.website_url),
		phone: clean(rec.phone),
		billingEmail: clean(rec.billing_email),
		address: clean(rec.address),
		countryCode: clean(rec.country_code),
		businessSummary: clean(rec.business_summary)
	};
	return Object.values(profile).some((v) => v !== null) ? profile : undefined;
}

export type ResolvedAiTransport =
	| {
			mode: 'direct';
			provider: AssistantAiProvider;
			model: string;
			apiKey: string;
			verifiedRole?: string;
			agentEmailConfigured?: boolean;
			agentEmailAddress?: string | null;
			currentUserEmail?: string | null;
			internalMemberEmails?: string[];
			orgProfile?: AssistantOrgProfile;
	  }
	| {
			mode: 'proxy';
			provider: AssistantAiProvider;
			model: string;
			baseURL: string;
			accessToken: string;
			orgId: string;
			anonKey: string;
			fetchImpl: typeof fetch;
			stubMode: boolean;
			verifiedRole?: string;
			agentEmailConfigured?: boolean;
			agentEmailAddress?: string | null;
			currentUserEmail?: string | null;
			internalMemberEmails?: string[];
			orgProfile?: AssistantOrgProfile;
	  };

const DEFAULT_MODELS: Record<AssistantAiProvider, string> = {
	openai: 'gpt-4o-mini',
	anthropic: 'claude-3-5-haiku-latest',
	google: 'gemini-2.0-flash',
	openrouter: 'openai/gpt-4o-mini'
};

function isSupportedProvider(value: unknown): value is AssistantAiProvider {
	return (
		value === 'openai' || value === 'anthropic' || value === 'google' || value === 'openrouter'
	);
}

export function isAssistantStubMode(): boolean {
	const flag = (privateEnv.AI_COMPLETION_STUB ?? '').trim().toLowerCase();
	return flag === '1' || flag === 'true' || flag === 'yes';
}

export function resolveUpstreamBase(): string {
	const upstream = resolveApiV1Upstream({
		apiV1Upstream: privateEnv.API_V1_UPSTREAM,
		publicSupabaseUrl: publicEnv.PUBLIC_SUPABASE_URL,
		fallback: 'http://127.0.0.1:54321/functions/v1/api-v1'
	});
	if (!upstream) {
		throw new Error('API upstream is not configured');
	}
	return upstream;
}

function readEnvFallbackCredentials(): Extract<ResolvedAiTransport, { mode: 'direct' }> | null {
	const rawProvider = (privateEnv.ASSISTANT_AI_PROVIDER ?? '').trim().toLowerCase();
	const apiKey = (privateEnv.ASSISTANT_AI_API_KEY ?? '').trim();
	if (!apiKey) return null;
	const provider: AssistantAiProvider = isSupportedProvider(rawProvider) ? rawProvider : 'openai';
	const model = (privateEnv.ASSISTANT_AI_MODEL ?? '').trim() || DEFAULT_MODELS[provider];
	return { mode: 'direct', provider, model, apiKey };
}

export class AssistantConfigError extends Error {
	readonly status: number;
	readonly code: string;
	constructor(status: number, code: string, message: string) {
		super(message);
		this.status = status;
		this.code = code;
	}
}

export function createAssistantProxyFetch(options: {
	accessToken: string;
	orgId: string;
	anonKey: string;
	fetchImpl: typeof fetch;
}): typeof fetch {
	return (input: RequestInfo | URL, init?: RequestInit) => {
		const headers = new Headers(init?.headers);
		// Strip dummy SDK provider auth headers; api-v1 injects the real Vault key upstream.
		headers.delete('x-api-key');
		headers.delete('x-goog-api-key');
		headers.set('authorization', `Bearer ${options.accessToken}`);
		headers.set('x-org-id', options.orgId);
		if (options.anonKey) headers.set('apikey', options.anonKey);
		return options.fetchImpl(input, { ...init, headers });
	};
}

export async function resolveOrgAiTransport(input: {
	accessToken: string;
	orgId: string;
	fetchImpl: typeof fetch;
}): Promise<ResolvedAiTransport> {
	const secret = (privateEnv.ASSISTANT_INTERNAL_SECRET ?? '').trim();
	const upstream = resolveUpstreamBase();
	const anonKey = (publicEnv.PUBLIC_SUPABASE_ANON_KEY ?? '').trim();

	// 1. Optional direct credential broker when ASSISTANT_INTERNAL_SECRET is configured on both ends.
	if (secret) {
		const headers = new Headers({
			'content-type': 'application/json',
			authorization: `Bearer ${input.accessToken}`,
			'x-org-id': input.orgId,
			'x-assistant-internal-secret': secret
		});
		if (anonKey) headers.set('apikey', anonKey);

		const response = await input.fetchImpl(`${upstream}/internal/ai-credentials`, {
			method: 'POST',
			headers,
			body: '{}'
		});

		if (response.ok) {
			const payload = (await response.json()) as {
				data?: {
					provider?: string;
					model?: string;
					api_key?: string;
					role?: string;
					agent_email_configured?: boolean;
					agent_email_address?: string | null;
					current_user_email?: string | null;
					internal_member_emails?: string[];
					org_profile?: unknown;
				};
			};
			const provider = payload.data?.provider;
			const apiKey = payload.data?.api_key?.trim();
			const verifiedRole =
				typeof payload.data?.role === 'string' && payload.data.role.trim()
					? payload.data.role.trim()
					: undefined;
			const internalMemberEmails = Array.isArray(payload.data?.internal_member_emails)
				? payload.data.internal_member_emails.filter(
						(e): e is string => typeof e === 'string' && e.trim().length > 0
					)
				: undefined;
			const orgProfile = parseOrgProfile(payload.data?.org_profile);
			if (isSupportedProvider(provider) && apiKey) {
				return {
					mode: 'direct',
					provider,
					model: payload.data?.model?.trim() || DEFAULT_MODELS[provider],
					apiKey,
					...(verifiedRole ? { verifiedRole } : {}),
					...(payload.data?.agent_email_configured !== undefined
						? { agentEmailConfigured: payload.data.agent_email_configured === true }
						: {}),
					...(payload.data?.agent_email_address !== undefined
						? { agentEmailAddress: payload.data.agent_email_address }
						: {}),
					...(payload.data?.current_user_email !== undefined
						? { currentUserEmail: payload.data.current_user_email }
						: {}),
					...(internalMemberEmails ? { internalMemberEmails } : {}),
					...(orgProfile ? { orgProfile } : {})
				};
			}
		}
		// If internal secret isn't matched on api-v1 yet (403) or unavailable, fall through to zero-config proxy.
	}

	// 2. Zero-config authenticated streaming proxy via api-v1 (API key stays inside Supabase Vault / api-v1).
	const providerHeaders = new Headers({
		accept: 'application/json',
		authorization: `Bearer ${input.accessToken}`,
		'x-org-id': input.orgId
	});
	if (anonKey) providerHeaders.set('apikey', anonKey);

	const providerResponse = await input.fetchImpl(`${upstream}/assistant/provider`, {
		method: 'GET',
		headers: providerHeaders
	});

	if (providerResponse.ok) {
		const payload = (await providerResponse.json()) as {
			data?: {
				provider?: string;
				model?: string;
				role?: string;
				stub_mode?: boolean;
				agent_email_configured?: boolean;
				agent_email_address?: string | null;
				current_user_email?: string | null;
				internal_member_emails?: string[];
				org_profile?: unknown;
			};
		};
		const provider = payload.data?.provider;
		const verifiedRole =
			typeof payload.data?.role === 'string' && payload.data.role.trim()
				? payload.data.role.trim()
				: undefined;
		const internalMemberEmails = Array.isArray(payload.data?.internal_member_emails)
			? payload.data.internal_member_emails.filter(
					(e): e is string => typeof e === 'string' && e.trim().length > 0
				)
			: undefined;
		const orgProfile = parseOrgProfile(payload.data?.org_profile);
		if (isSupportedProvider(provider)) {
			return {
				mode: 'proxy',
				provider,
				model: payload.data?.model?.trim() || DEFAULT_MODELS[provider],
				baseURL: `${upstream}/assistant/llm/${provider}`,
				accessToken: input.accessToken,
				orgId: input.orgId,
				anonKey,
				fetchImpl: input.fetchImpl,
				stubMode: payload.data?.stub_mode === true,
				...(verifiedRole ? { verifiedRole } : {}),
				...(payload.data?.agent_email_configured !== undefined
					? { agentEmailConfigured: payload.data.agent_email_configured === true }
					: {}),
				...(payload.data?.agent_email_address !== undefined
					? { agentEmailAddress: payload.data.agent_email_address }
					: {}),
				...(payload.data?.current_user_email !== undefined
					? { currentUserEmail: payload.data.current_user_email }
					: {}),
				...(internalMemberEmails ? { internalMemberEmails } : {}),
				...(orgProfile ? { orgProfile } : {})
			};
		}
	}

	// 3. Optional single-tenant environment variable fallback.
	const fallback = readEnvFallbackCredentials();
	if (fallback) return fallback;

	if (providerResponse.status === 404) {
		throw new AssistantConfigError(
			502,
			'ASSISTANT_BACKEND_UPDATE_REQUIRED',
			'The Supabase api-v1 Edge Function needs to be deployed with the latest assistant routes.'
		);
	}

	if (providerResponse.status !== 409) {
		const errBody = (await providerResponse.json().catch(() => null)) as {
			error?: { message?: string; code?: string };
		} | null;
		throw new AssistantConfigError(
			providerResponse.status >= 400 && providerResponse.status < 500
				? providerResponse.status
				: 502,
			errBody?.error?.code ?? 'AI_PROVIDER_LOOKUP_FAILED',
			errBody?.error?.message ?? 'Could not resolve AI provider for this organisation.'
		);
	}

	throw new AssistantConfigError(
		409,
		'AI_PROVIDER_NOT_CONFIGURED',
		'No AI provider is connected for this organisation. Connect OpenAI, Anthropic, Google, or OpenRouter under Organisation → Integrations.'
	);
}

export function createLanguageModel(transport: ResolvedAiTransport): LanguageModel {
	if (transport.mode === 'proxy') {
		const proxyFetch = createAssistantProxyFetch({
			accessToken: transport.accessToken,
			orgId: transport.orgId,
			anonKey: transport.anonKey,
			fetchImpl: transport.fetchImpl
		});

		switch (transport.provider) {
			case 'openai': {
				const openai = createOpenAI({
					apiKey: 'proxy',
					baseURL: transport.baseURL,
					fetch: proxyFetch
				});
				return openai.chat(transport.model);
			}
			case 'anthropic': {
				const anthropic = createAnthropic({
					apiKey: 'proxy',
					baseURL: transport.baseURL,
					fetch: proxyFetch
				});
				return anthropic(transport.model);
			}
			case 'google': {
				const google = createGoogleGenerativeAI({
					apiKey: 'proxy',
					baseURL: transport.baseURL,
					fetch: proxyFetch
				});
				return google(transport.model);
			}
			case 'openrouter': {
				const openrouter = createOpenAICompatible({
					name: 'openrouter',
					baseURL: transport.baseURL,
					apiKey: 'proxy',
					fetch: proxyFetch
				});
				return openrouter.chatModel(transport.model);
			}
		}
	}

	switch (transport.provider) {
		case 'openai': {
			const openai = createOpenAI({ apiKey: transport.apiKey });
			return openai.chat(transport.model);
		}
		case 'anthropic': {
			const anthropic = createAnthropic({ apiKey: transport.apiKey });
			return anthropic(transport.model);
		}
		case 'google': {
			const google = createGoogleGenerativeAI({ apiKey: transport.apiKey });
			return google(transport.model);
		}
		case 'openrouter': {
			const openrouter = createOpenAICompatible({
				name: 'openrouter',
				baseURL: 'https://openrouter.ai/api/v1',
				apiKey: transport.apiKey,
				headers: {
					'HTTP-Referer': 'https://headquarters.local',
					'X-Title': 'Headquarters'
				}
			});
			return openrouter.chatModel(transport.model);
		}
	}
}
