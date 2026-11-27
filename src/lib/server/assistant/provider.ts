import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import { env as privateEnv } from '$env/dynamic/private';
import { env as publicEnv } from '$env/dynamic/public';
import { resolveApiV1Upstream } from '$lib/auth/proxy.js';

export type AssistantAiProvider = 'openai' | 'anthropic' | 'google' | 'openrouter';

export interface ResolvedAiCredentials {
	provider: AssistantAiProvider;
	model: string;
	apiKey: string;
}

const DEFAULT_MODELS: Record<AssistantAiProvider, string> = {
	openai: 'gpt-4o-mini',
	anthropic: 'claude-3-5-haiku-latest',
	google: 'gemini-2.0-flash',
	openrouter: 'openai/gpt-4o-mini'
};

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

function readEnvFallbackCredentials(): ResolvedAiCredentials | null {
	const rawProvider = (privateEnv.ASSISTANT_AI_PROVIDER ?? '').trim().toLowerCase();
	const apiKey = (privateEnv.ASSISTANT_AI_API_KEY ?? '').trim();
	if (!apiKey) return null;
	const provider: AssistantAiProvider =
		rawProvider === 'openai' ||
		rawProvider === 'anthropic' ||
		rawProvider === 'google' ||
		rawProvider === 'openrouter'
			? rawProvider
			: 'openai';
	const model = (privateEnv.ASSISTANT_AI_MODEL ?? '').trim() || DEFAULT_MODELS[provider];
	return { provider, model, apiKey };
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

export async function resolveOrgAiCredentials(input: {
	accessToken: string;
	orgId: string;
	fetchImpl: typeof fetch;
}): Promise<ResolvedAiCredentials> {
	const secret = (privateEnv.ASSISTANT_INTERNAL_SECRET ?? '').trim();
	const upstream = resolveUpstreamBase();

	if (secret) {
		const headers = new Headers({
			'content-type': 'application/json',
			authorization: `Bearer ${input.accessToken}`,
			'x-org-id': input.orgId,
			'x-assistant-internal-secret': secret
		});
		const anon = (publicEnv.PUBLIC_SUPABASE_ANON_KEY ?? '').trim();
		if (anon) headers.set('apikey', anon);

		const response = await input.fetchImpl(`${upstream}/internal/ai-credentials`, {
			method: 'POST',
			headers,
			body: '{}'
		});

		if (response.ok) {
			const payload = (await response.json()) as {
				data?: { provider?: string; model?: string; api_key?: string };
			};
			const provider = payload.data?.provider as AssistantAiProvider | undefined;
			const apiKey = payload.data?.api_key?.trim();
			if (
				provider &&
				['openai', 'anthropic', 'google', 'openrouter'].includes(provider) &&
				apiKey
			) {
				return {
					provider,
					model: payload.data?.model?.trim() || DEFAULT_MODELS[provider],
					apiKey
				};
			}
		} else if (response.status !== 409) {
			const fallback = readEnvFallbackCredentials();
			if (fallback) return fallback;
			const errBody = (await response.json().catch(() => null)) as {
				error?: { message?: string; code?: string };
			} | null;
			throw new AssistantConfigError(
				response.status >= 400 && response.status < 500 ? response.status : 502,
				errBody?.error?.code ?? 'AI_CREDENTIALS_ERROR',
				errBody?.error?.message ?? 'Could not resolve AI provider credentials'
			);
		}
	}

	const fallback = readEnvFallbackCredentials();
	if (fallback) return fallback;

	throw new AssistantConfigError(
		409,
		'AI_PROVIDER_NOT_CONFIGURED',
		'No AI provider is connected for this organisation. Connect OpenAI, Anthropic, Google, or OpenRouter under Organisation → Integrations.'
	);
}

export function createLanguageModel(creds: ResolvedAiCredentials): LanguageModel {
	switch (creds.provider) {
		case 'openai': {
			const openai = createOpenAI({ apiKey: creds.apiKey });
			return openai(creds.model);
		}
		case 'anthropic': {
			const anthropic = createAnthropic({ apiKey: creds.apiKey });
			return anthropic(creds.model);
		}
		case 'google': {
			const google = createGoogleGenerativeAI({ apiKey: creds.apiKey });
			return google(creds.model);
		}
		case 'openrouter': {
			const openrouter = createOpenAICompatible({
				name: 'openrouter',
				baseURL: 'https://openrouter.ai/api/v1',
				apiKey: creds.apiKey,
				headers: {
					'HTTP-Referer': 'https://headquarters.local',
					'X-Title': 'Headquarters'
				}
			});
			return openrouter.chatModel(creds.model);
		}
	}
}
