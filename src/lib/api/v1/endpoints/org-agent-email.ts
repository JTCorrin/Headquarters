import { isApiClientError } from '../errors.js';
import type { ApiRequestFn } from '../request.js';
import type {
	ApiMailboxOAuthProvider,
	ApiMailboxOAuthStart,
	AgentInboxPage,
	AgentInboxMessage,
	ApiOrgAgentEmailAccount,
	ApiOrgAgentEmailPutBody,
	ApiOrgAgentEmailRun,
	ApiOrgAgentEmailSyncResult,
	ApiOrgAgentEmailTestResult
} from '../types.js';
import type { OrgAgentEmailEndpoints } from './types.js';

export function createOrgAgentEmailEndpoints(request: ApiRequestFn): OrgAgentEmailEndpoints {
	const inbox = '/api/v1/organisation/agent-email/inbox';
	return {
		inbox: async (view, offset) =>
			(await request<AgentInboxPage>(inbox, { orgScoped: true, query: { view, offset } })).data,
		message: async (id) =>
			(await request<AgentInboxMessage>(inbox + '/' + encodeURIComponent(id), { orgScoped: true }))
				.data,
		review: async (id, version, action, reply) =>
			(
				await request<AgentInboxMessage>(inbox + '/' + encodeURIComponent(id) + '/' + action, {
					orgScoped: true,
					method: 'POST',
					ifMatchVersion: version,
					body: reply === undefined ? {} : { reply_text: reply }
				})
			).data,
		get: async (signal) => {
			try {
				const { data } = await request<ApiOrgAgentEmailAccount>(
					'/api/v1/organisation/agent-email',
					{ orgScoped: true, signal }
				);
				return data;
			} catch (error) {
				if (isApiClientError(error) && (error.status === 404 || error.status === 403)) {
					return null;
				}
				throw error;
			}
		},
		put: async (body: ApiOrgAgentEmailPutBody, signal) => {
			const { data } = await request<ApiOrgAgentEmailAccount>('/api/v1/organisation/agent-email', {
				method: 'PUT',
				body,
				orgScoped: true,
				signal
			});
			return data;
		},
		test: async (signal) => {
			const { data } = await request<ApiOrgAgentEmailTestResult>(
				'/api/v1/organisation/agent-email/test',
				{
					method: 'POST',
					body: {},
					orgScoped: true,
					signal
				}
			);
			return data;
		},
		sync: async (signal) => {
			const { data } = await request<ApiOrgAgentEmailSyncResult>(
				'/api/v1/organisation/agent-email/sync',
				{
					method: 'POST',
					body: {},
					orgScoped: true,
					signal
				}
			);
			return data;
		},
		listRuns: async (limit = 20, signal) => {
			try {
				const { data } = await request<ApiOrgAgentEmailRun[]>(
					`/api/v1/organisation/agent-email/runs?limit=${encodeURIComponent(String(limit))}`,
					{ orgScoped: true, signal }
				);
				return Array.isArray(data) ? data : [];
			} catch (error) {
				if (isApiClientError(error) && (error.status === 404 || error.status === 403)) {
					return [];
				}
				throw error;
			}
		},
		disconnect: async (signal) => {
			await request<null>('/api/v1/organisation/agent-email', {
				method: 'DELETE',
				orgScoped: true,
				signal
			});
		},
		startOAuth: async (provider: ApiMailboxOAuthProvider, signal) => {
			const { data } = await request<ApiMailboxOAuthStart>(
				`/api/v1/organisation/agent-email/oauth/start?provider=${encodeURIComponent(provider)}`,
				{ orgScoped: true, signal }
			);
			return data;
		},
		completeOAuth: async (params: { code: string; state: string }, signal) => {
			const { data } = await request<ApiOrgAgentEmailAccount>(
				'/api/v1/organisation/agent-email/oauth/callback',
				{
					method: 'POST',
					body: params,
					orgScoped: true,
					signal
				}
			);
			return data;
		}
	};
}
