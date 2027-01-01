import { describe, expect, it } from 'vitest';
import { appNavGroups } from './nav.js';

function navHrefs(groups: ReturnType<typeof appNavGroups>): string[] {
	return groups.flatMap((g) => g.items.map((item) => item.href));
}

describe('appNavGroups', () => {
	it('limits the Agent Inbox to organisation owners and admins', () => {
		for (const role of ['owner', 'admin', 'member', 'readonly', 'billing'] as const) {
			expect(navHrefs(appNavGroups('Agent Inbox', role)).includes('/org/agent-inbox')).toBe(
				role === 'owner' || role === 'admin'
			);
		}
	});

	it('restricts billing (Accountant / Billing) members strictly to financial & assistant routes', () => {
		const hrefs = navHrefs(appNavGroups('Assistant', 'billing'));

		expect(hrefs).toEqual([
			'/',
			'/dashboard',
			'/clients',
			'/products',
			'/invoices',
			'/recurring-invoices',
			'/bills',
			'/payments',
			'/select-org'
		]);

		// Must not expose CRM sales, work, comms, or admin routes
		for (const forbidden of [
			'/contacts',
			'/leads',
			'/quotes',
			'/tasks',
			'/meetings',
			'/projects',
			'/notes',
			'/email',
			'/email/templates',
			'/campaigns',
			'/playbooks',
			'/documents',
			'/settings',
			'/org/config',
			'/org/integrations',
			'/org/team',
			'/org/api-keys',
			'/org/audit-log'
		]) {
			expect(hrefs).not.toContain(forbidden);
		}
	});

	it('includes full navigation and org config routes for owners', () => {
		const hrefs = navHrefs(appNavGroups('Dashboard', 'owner'));
		expect(hrefs).toContain('/contacts');
		expect(hrefs).toContain('/leads');
		expect(hrefs).toContain('/quotes');
		expect(hrefs).toContain('/org/config');
		expect(hrefs).toContain('/org/integrations');
		expect(hrefs).toContain('/org/team');
		expect(hrefs).toContain('/settings');
	});

	it('exposes /org/integrations to admins for Agent Email while keeping /org/config owner-only', () => {
		const hrefs = navHrefs(appNavGroups('Integrations', 'admin'));
		expect(hrefs).toContain('/org/integrations');
		expect(hrefs).not.toContain('/org/config');
	});
});
