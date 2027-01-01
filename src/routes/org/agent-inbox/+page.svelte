<script lang="ts">
	import { goto, beforeNavigate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { getApiV1Client } from '$lib/api/v1/index.js';
	import { getAuthSession } from '$lib/auth/index.js';
	import { logoutAndRedirect } from '$lib/auth/logout.js';
	import { getOrgSession } from '$lib/org/index.js';
	import { appNavGroups } from '$lib/org/nav.js';
	import { canMutateAgentEmail } from '$lib/schemas/org-agent-email.js';
	import type { OrganisationCreateData } from '$lib/schemas/organisation.js';
	import { membershipFromCreateResult, toOrganisationCreateBody } from '$lib/api/v1/mappers.js';
	import { userMessage } from '$lib/api/v1/errors.js';
	import AppShell from '$lib/components/crm/app-shell.svelte';
	import AgentInbox from '$lib/components/crm/agent-inbox.svelte';

	const api = getApiV1Client();
	const session = getOrgSession();
	const auth = getAuthSession();
	const current = $derived(session.memberships.find((m) => m.org_id === session.selectedOrgId));
	let createError = $state<string | null>(null);
	let dirty = $state(false);
	function canLeave() {
		return !dirty || window.confirm('Discard your unsaved reply?');
	}
	beforeNavigate(({ cancel }) => {
		if (!canLeave()) cancel();
	});
	function switchOrg(id: string) {
		if (!canLeave()) return;
		dirty = false;
		session.selectOrg(id);
	}
	async function createOrg(data: OrganisationCreateData) {
		if (!canLeave()) return false;
		createError = null;
		try {
			const membership = membershipFromCreateResult(
				await api.organisations.create(toOrganisationCreateBody(data))
			);
			session.setMemberships([...session.memberships, membership]);
			dirty = false;
			session.selectOrg(membership.org_id);
			return true;
		} catch (error) {
			createError = userMessage(error, 'Could not create organisation.');
			return false;
		}
	}
	$effect(() => {
		if (!session.selectedOrgId) void goto(resolve('/select-org'));
	});
</script>

<svelte:head><title>Agent Inbox · Headquarters</title></svelte:head>
{#if current}
	<AppShell
		currentOrgId={current.org_id}
		memberships={session.memberships}
		orgName={current.org_name}
		navGroups={appNavGroups('Agent Inbox', current.role)}
		onSwitchOrg={switchOrg}
		onValidCreate={createOrg}
		{createError}
		onLogout={async () => {
			if (!canLeave()) return;
			dirty = false;
			await logoutAndRedirect(auth, session);
		}}
	>
		{#if canMutateAgentEmail(current.role)}
			{#key session.cacheGeneration}
				<AgentInbox mailbox={api.orgAgentEmail} bind:dirty />
			{/key}
		{:else}
			<p class="p-6" role="alert">Only owners and admins can review agent email.</p>
		{/if}
	</AppShell>
{:else}
	<p class="p-6" role="status">Loading organisation…</p>
{/if}
