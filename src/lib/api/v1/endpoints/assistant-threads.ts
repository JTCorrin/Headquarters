import type { ApiRequestFn } from '../request.js';
import type { ApiAssistantThread, ApiAssistantThreadDetail } from '../types.js';
import type { AssistantThreadsEndpoints } from './types.js';

export function createAssistantThreadsEndpoints(request: ApiRequestFn): AssistantThreadsEndpoints {
	return {
		list: async (limit = 30, signal) => {
			const { data } = await request<ApiAssistantThread[]>('/api/v1/assistant/threads', {
				orgScoped: true,
				query: { limit },
				signal
			});
			return data;
		},
		create: async (title, signal) => {
			const { data } = await request<ApiAssistantThread>('/api/v1/assistant/threads', {
				method: 'POST',
				orgScoped: true,
				body: title ? { title } : {},
				signal
			});
			return data;
		},
		get: async (id, signal) => {
			const { data } = await request<ApiAssistantThreadDetail>(
				`/api/v1/assistant/threads/${encodeURIComponent(id)}`,
				{ orgScoped: true, signal }
			);
			return data;
		},
		rename: async (id, title, signal) => {
			const { data } = await request<ApiAssistantThread>(
				`/api/v1/assistant/threads/${encodeURIComponent(id)}`,
				{
					method: 'PATCH',
					orgScoped: true,
					body: { title },
					signal
				}
			);
			return data;
		},
		remove: async (id, signal) => {
			const { data } = await request<{ deleted: boolean; id: string }>(
				`/api/v1/assistant/threads/${encodeURIComponent(id)}`,
				{ method: 'DELETE', orgScoped: true, signal }
			);
			return data;
		},
		saveMessages: async (id, messages, title, signal) => {
			const { data } = await request<{ saved: number }>(
				`/api/v1/assistant/threads/${encodeURIComponent(id)}/messages`,
				{
					method: 'PUT',
					orgScoped: true,
					body: { messages, ...(title ? { title } : {}) },
					signal
				}
			);
			return data;
		}
	};
}
