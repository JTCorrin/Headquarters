import { describe, expect, it } from 'vitest';
import { notificationDeepLink } from './notification-deep-link.js';
import type { ApiUserNotification } from '$lib/api/v1/types.js';

function row(overrides: Partial<ApiUserNotification> = {}): ApiUserNotification {
	return {
		id: 'n1',
		org_id: 'o1',
		kind: 'email.received',
		title: 'Hello',
		body: null,
		source_type: 'email_message',
		source_id: 'msg-1',
		read_at: null,
		created_at: '2026-08-07T00:00:00.000Z',
		...overrides
	};
}

describe('notificationDeepLink', () => {
	it('links email.received to the inbox message', () => {
		expect(notificationDeepLink(row())).toBe('/email?message=msg-1');
	});

	it('links timeline.mention to the entity timeline focus query', () => {
		expect(
			notificationDeepLink(
				row({
					kind: 'timeline.mention',
					source_type: 'timeline_event',
					source_id: 'evt-9',
					payload: {
						entity_type: 'client',
						entity_id: 'client-1',
						timeline_event_id: 'evt-9'
					}
				})
			)
		).toBe('/clients/client-1?timeline=evt-9');
	});

	it('returns null when mention payload is incomplete', () => {
		expect(
			notificationDeepLink(
				row({
					kind: 'timeline.mention',
					source_type: 'timeline_event',
					source_id: 'evt-9',
					payload: { entity_type: 'client' }
				})
			)
		).toBeNull();
	});

	it('links assistant job completion notification directly to the assistant thread', () => {
		expect(
			notificationDeepLink(
				row({
					kind: 'assistant.job_completed',
					source_type: 'assistant_job_run',
					source_id: 'run-1',
					payload: {
						job_id: 'job-1',
						run_id: 'run-1',
						thread_id: 'thread-42'
					}
				})
			)
		).toBe('/?thread=thread-42');
	});

	it('falls back to opening the scheduled jobs drawer when no thread_id is present', () => {
		expect(
			notificationDeepLink(
				row({
					kind: 'assistant.job_failed',
					source_type: 'assistant_job_run',
					source_id: 'run-2',
					payload: {
						job_id: 'job-9',
						run_id: 'run-2'
					}
				})
			)
		).toBe('/?jobs=1&job=job-9');
	});

	it('links assistant.email_sent notifications to the assistant thread (or integrations fallback)', () => {
		expect(
			notificationDeepLink(
				row({
					kind: 'assistant.email_sent',
					source_type: 'agent_email_run',
					source_id: 'email-run-1',
					payload: {
						thread_id: 'thread-99',
						email_run_id: 'email-run-1'
					}
				})
			)
		).toBe('/?thread=thread-99');

		expect(
			notificationDeepLink(
				row({
					kind: 'assistant.email_sent',
					source_type: 'agent_email_run',
					source_id: 'email-run-2',
					payload: {
						email_run_id: 'email-run-2'
					}
				})
			)
		).toBe('/org/integrations');
	});
});
