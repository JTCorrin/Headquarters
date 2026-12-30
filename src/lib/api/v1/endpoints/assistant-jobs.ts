import type { ApiRequestFn } from '../request.js';
import type {
	ApiAssistantJobCreateBody,
	ApiAssistantJobDetail,
	ApiAssistantJobListMeta,
	ApiAssistantJobRunResult,
	ApiAssistantJobUpdateBody,
	ApiAssistantScheduledJob
} from '../types.js';
import type { AssistantJobsEndpoints } from './types.js';

export function createAssistantJobsEndpoints(request: ApiRequestFn): AssistantJobsEndpoints {
	return {
		list: async (params, signal) => {
			const res = await request<ApiAssistantScheduledJob[]>('/api/v1/assistant/jobs', {
				orgScoped: true,
				query: params
					? {
							status: params.status,
							limit: params.limit
						}
					: undefined,
				signal
			});
			const rawMeta = (res.meta ?? {}) as Partial<ApiAssistantJobListMeta>;
			return {
				data: res.data,
				meta: {
					agent_email_active: rawMeta.agent_email_active === true,
					agent_email_address:
						typeof rawMeta.agent_email_address === 'string' ? rawMeta.agent_email_address : null
				}
			};
		},
		create: async (body: ApiAssistantJobCreateBody, signal) => {
			const { data } = await request<ApiAssistantScheduledJob>('/api/v1/assistant/jobs', {
				method: 'POST',
				orgScoped: true,
				body,
				signal
			});
			return data;
		},
		get: async (id, signal) => {
			const { data } = await request<ApiAssistantJobDetail>(
				`/api/v1/assistant/jobs/${encodeURIComponent(id)}`,
				{ orgScoped: true, signal }
			);
			return data;
		},
		update: async (id, version, body: ApiAssistantJobUpdateBody, signal) => {
			const { data } = await request<ApiAssistantScheduledJob>(
				`/api/v1/assistant/jobs/${encodeURIComponent(id)}`,
				{
					method: 'PATCH',
					orgScoped: true,
					ifMatchVersion: version,
					body,
					signal
				}
			);
			return data;
		},
		remove: async (id, version, signal) => {
			const { data } = await request<{ deleted: boolean; id: string }>(
				`/api/v1/assistant/jobs/${encodeURIComponent(id)}`,
				{
					method: 'DELETE',
					orgScoped: true,
					ifMatchVersion: version,
					signal
				}
			);
			return data;
		},
		runNow: async (id, signal) => {
			const { data } = await request<ApiAssistantJobRunResult>(
				`/api/v1/assistant/jobs/${encodeURIComponent(id)}/run`,
				{
					method: 'POST',
					orgScoped: true,
					body: {},
					signal
				}
			);
			return data;
		}
	};
}
