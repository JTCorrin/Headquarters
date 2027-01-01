import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import { createApiV1Client } from '$lib/api/v1/client.js';
import { apiError, createMockFetch } from '$lib/api/v1/mock-fetch.js';
import type { AgentInboxMessage } from '$lib/api/v1/types.js';
import AgentInbox from './agent-inbox.svelte';

function setup(options: { legacy?: boolean; conflict?: boolean } = {}) {
	const path = '/api/v1/organisation/agent-email/inbox';
	const item: AgentInboxMessage = {
		id: 'one',
		sender_email: 'client@example.test',
		subject: 'Payment query',
		recipient_emails: ['assistant@org.test'],
		status: 'pending_review',
		created_at: '2027-01-01T10:00:00Z',
		reviewed_at: null,
		reviewer_name: null,
		inbox_body: options.legacy ? null : 'Is this invoice outstanding?',
		inbox_truncated: false,
		reply_text: null,
		review_version: 1,
		error_message: null
	};
	const actions: unknown[] = [];
	const api = createApiV1Client({
		getOrgId: () => 'org',
		fetch: createMockFetch({
			['GET ' + path]: (req) => {
				const history = new URL(req.url).searchParams.get('view') === 'history';
				const messages = history === (item.status !== 'pending_review') ? [item] : [];
				return { body: { data: { messages, total: messages.length } } };
			},
			['GET ' + path + '/one']: () => ({ body: { data: item } }),
			'*': async (req) => {
				const action = new URL(req.url).pathname.split('/').pop();
				const body = await req.json();
				actions.push([action, req.headers.get('if-match'), body]);
				if (options.conflict)
					return apiError(412, 'PRECONDITION_FAILED', 'Another reviewer handled this email.');
				item.review_version++;
				if (action === 'recover') item.inbox_body = 'An older email';
				if (action === 'draft') item.reply_text = 'Proposed text';
				if (body.reply_text) item.reply_text = body.reply_text;
				if (action === 'approve' || action === 'deny') {
					item.status = action === 'approve' ? 'replied' : 'denied';
					item.reviewer_name = 'Ada';
					item.reviewed_at = '2027-01-01T11:00:00Z';
				}
				return { body: { data: item } };
			}
		})
	});
	render(AgentInbox, { mailbox: api.orgAgentEmail });
	return actions;
}

async function selectEmail() {
	await page.getByRole('button', { name: /Payment query/ }).click();
}

describe('Agent Inbox', () => {
	it('only sends the edited reply after approval and records the reviewer in history', async () => {
		const actions = setup();
		await selectEmail();
		await expect.element(page.getByText('Is this invoice outstanding?')).toBeVisible();
		const approve = page.getByRole('button', { name: 'Approve & Send' });
		await expect.element(approve).toBeDisabled();
		await page.getByRole('button', { name: 'Draft with AI' }).click();
		const reply = page.getByRole('textbox');
		await expect.element(reply).toHaveValue('Proposed text');
		await reply.fill('We received your payment.');
		await page.getByRole('button', { name: 'Save draft' }).click();
		await expect.element(page.getByText('Draft saved.')).toBeVisible();
		expect(actions).toEqual([
			['draft', '"1"', {}],
			['save', '"2"', { reply_text: 'We received your payment.' }]
		]);
		await approve.click();
		await expect.element(page.getByText(/Reply sent to client/)).toBeVisible();
		expect(actions[2]).toEqual(['approve', '"3"', { reply_text: 'We received your payment.' }]);
		await page.getByRole('button', { name: /History/ }).click();
		await selectEmail();
		await expect.element(page.getByText(/Approved by Ada/)).toBeVisible();
		await expect.element(page.getByText('We received your payment.')).toBeVisible();
		await expect.element(approve).not.toBeInTheDocument();
	});

	it('recovers older messages and denies without generating or sending a reply', async () => {
		const actions = setup({ legacy: true });
		await selectEmail();
		await expect.element(page.getByRole('textbox')).not.toBeInTheDocument();
		await page.getByText('Load from mailbox').click();
		await expect.element(page.getByText('An older email')).toBeVisible();
		await page.getByText('Deny', { exact: true }).click();
		await page.getByText('Confirm denial').click();
		await expect.element(page.getByText(/No email was sent/)).toBeVisible();
		expect(actions).toEqual([
			['recover', '"1"', {}],
			['deny', '"2"', {}]
		]);
	});

	it('retains the local reply on a review conflict', async () => {
		setup({ conflict: true });
		await selectEmail();
		await page.getByRole('textbox').fill('Review this');
		await page.getByText('Approve & Send').click();
		await expect.element(page.getByRole('alert')).toHaveTextContent(/Another reviewer/);
		await expect.element(page.getByRole('textbox')).toHaveValue('Review this');
	});
});
