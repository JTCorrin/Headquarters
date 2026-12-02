<script lang="ts">
	import { untrack } from 'svelte';
	import type { ApiV1Client } from '$lib/api/v1/client.js';
	import { userMessage as sharedUserMessage } from '$lib/api/v1/errors.js';
	import {
		assigneeOptionsFromOrgMembers,
		isTaskDueBeforeToday,
		membershipFromCreateResult,
		roleFromMemberships,
		toDashboardMeeting,
		toMeetingListItem,
		toOrganisationCreateBody,
		toOrgMembershipSummary,
		toTaskListItem
	} from '$lib/api/v1/mappers.js';
	import type {
		ApiDashboardSummary,
		ApiOrgMember,
		ApiOrganisationMembership
	} from '$lib/api/v1/types.js';
	import {
		dashboardAttentionFromSummary,
		dashboardStatsFromSummary
	} from '$lib/crm/dashboard-money.js';
	import { appNavGroups } from '$lib/org/nav.js';
	import type { OrgSession } from '$lib/org/session.svelte.js';
	import type { MembershipRole, OrganisationCreateData } from '$lib/schemas/organisation.js';
	import type { MeetingListItem } from '$lib/schemas/meeting.js';
	import type { TaskAssigneeOption, TaskListItem } from '$lib/schemas/task.js';
	import AssistantChat, {
		type AssistantStarterPrompt
	} from '$lib/components/assistant/assistant-chat.svelte';
	import AppShell from './app-shell.svelte';
	import CommandCenterPulse from './command-center-pulse.svelte';
	import type {
		DashboardAttentionItem,
		DashboardMeeting,
		DashboardStat
	} from './dashboard-page.svelte';

	export interface CommandCenterPageProps {
		api: ApiV1Client;
		session: OrgSession;
		onMissingOrg?: () => void;
		onSwitchNavigate?: (orgId: string) => void;
		onLogout?: () => void | Promise<void>;
		class?: string;
	}

	let {
		api,
		session,
		onMissingOrg,
		onSwitchNavigate,
		onLogout,
		class: className
	}: CommandCenterPageProps = $props();

	let loadingPulse = $state(false);
	let pulseCollapsed = $state(false);
	let tasks = $state<TaskListItem[]>([]);
	let moneySummary = $state<ApiDashboardSummary | null>(null);
	let upcomingMeetingItems = $state<MeetingListItem[]>([]);
	let assigneeOptions = $state<TaskAssigneeOption[]>([]);
	let currentMembershipId = $state<string | null>(null);
	let orgCurrency = $state('GBP');
	let orgTimezone = $state('UTC');
	let switchError = $state<string | null>(null);
	let createError = $state<string | null>(null);
	let busy = $state(false);
	let chatRef = $state<AssistantChat | null>(null);

	const currentOrgId = $derived(session.selectedOrgId ?? '');
	const orgName = $derived(
		session.memberships.find((m) => m.org_id === session.selectedOrgId)?.org_name ?? 'Organisation'
	);
	const role = $derived(
		(roleFromMemberships(session.memberships, session.selectedOrgId) ?? 'member') as MembershipRole
	);
	const isBillingRole = $derived(role === 'billing');
	const navGroups = $derived(appNavGroups('Assistant', role));

	const ACCOUNTANT_STARTERS: AssistantStarterPrompt[] = [
		{
			label: 'Unpaid & overdue invoices',
			prompt:
				'Show me all unpaid and overdue invoices in a table with client names, issue dates, due dates, and balances.'
		},
		{
			label: 'Monthly revenue & cashflow',
			prompt:
				'Plot a chart comparing monthly cash collected vs booked invoices over the last 6 months and summarize key trends.'
		},
		{
			label: 'Vendor bills & payables',
			prompt:
				'List all open and overdue vendor bills with vendor names, due dates, and amounts due.'
		},
		{
			label: 'Tax / VAT breakdown',
			prompt:
				'Summarize subtotal, tax, and gross totals across recent invoices and vendor bills grouped by status and tax rate.'
		},
		{
			label: 'Recurring revenue summary',
			prompt:
				'Summarize active recurring invoice schedules with clients, cadence, and amounts.'
		},
		{
			label: 'Bills & receipts check',
			prompt:
				'Review recent vendor bills and check which ones have uploaded receipt attachments.'
		}
	];

	const openTasks = $derived(
		tasks.filter((t) => t.rawStatus !== 'done' && t.rawStatus !== 'cancelled')
	);
	const overdueTasks = $derived(openTasks.filter((t) => isTaskDueBeforeToday(t.dueAt)));
	const upcomingMeetings = $derived.by((): DashboardMeeting[] =>
		upcomingMeetingItems.map(toDashboardMeeting)
	);

	const stats = $derived.by((): DashboardStat[] => {
		if (moneySummary) return dashboardStatsFromSummary(moneySummary);
		return [
			{ label: 'My open tasks', value: String(openTasks.length), hint: 'Assigned to you' },
			{ label: 'Overdue', value: String(overdueTasks.length), hint: 'Tasks past due' },
			{ label: 'Meetings', value: String(upcomingMeetings.length), hint: 'Upcoming' }
		];
	});

	const attentionItems = $derived.by((): DashboardAttentionItem[] => {
		if (moneySummary) return dashboardAttentionFromSummary(moneySummary);
		return overdueTasks.slice(0, 5).map((task) => ({
			id: task.id,
			label: task.title,
			detail: `${task.relatedTo === '—' ? 'Task' : task.relatedTo} · due ${task.dueOn}`,
			tone: 'warn' as const
		}));
	});

	interface RequestEpoch {
		orgId: string | null;
		generation: number;
	}

	const liveEpoch: RequestEpoch = { orgId: null, generation: -1 };

	$effect(() => {
		liveEpoch.orgId = session.selectedOrgId;
		liveEpoch.generation = session.cacheGeneration;
	});

	function captureEpoch(): RequestEpoch {
		return { orgId: liveEpoch.orgId, generation: liveEpoch.generation };
	}

	function isStale(epoch: RequestEpoch): boolean {
		return epoch.orgId !== liveEpoch.orgId || epoch.generation !== liveEpoch.generation;
	}

	function resetOrgState() {
		tasks = [];
		moneySummary = null;
		upcomingMeetingItems = [];
		assigneeOptions = [];
		currentMembershipId = null;
	}

	function syncAssigneeContext(rows: ApiOrganisationMembership[], members: ApiOrgMember[]) {
		const current = rows.find((row) => row.organisation.id === session.selectedOrgId);
		currentMembershipId = current?.membership.id ?? null;
		if (current?.organisation.default_currency) {
			orgCurrency = current.organisation.default_currency;
		}
		if (current?.organisation.timezone) {
			orgTimezone = current.organisation.timezone;
		}
		assigneeOptions = assigneeOptionsFromOrgMembers(members, currentMembershipId);
	}

	async function loadPulse() {
		if (!session.selectedOrgId) {
			onMissingOrg?.();
			return;
		}
		const epoch = captureEpoch();
		loadingPulse = true;
		try {
			const membershipRows = await api.organisations.list();
			if (isStale(epoch)) return;
			if (session.memberships.length === 0) {
				session.setMemberships(membershipRows.map(toOrgMembershipSummary));
			}

			const currentRole = (roleFromMemberships(session.memberships, session.selectedOrgId) ??
				'member') as MembershipRole;
			const orgMembers =
				currentRole === 'billing'
					? ([] as ApiOrgMember[])
					: await api.orgMembers.list().catch(() => [] as ApiOrgMember[]);
			if (isStale(epoch)) return;
			syncAssigneeContext(membershipRows, orgMembers);

			const [listedTasks, summary, upcoming] = await Promise.all([
				currentRole === 'billing'
					? Promise.resolve(null)
					: api.tasks.list({ limit: 50, assignee: 'me' }).catch(() => null),
				api.dashboard.summary().catch(() => null),
				currentRole === 'billing'
					? Promise.resolve(null)
					: api.meetings.list({ limit: 5, upcoming: true }).catch(() => null)
			]);
			if (isStale(epoch)) return;

			if (listedTasks) {
				tasks = listedTasks.data.map((task) =>
					toTaskListItem(task, { currentMembershipId, assigneeOptions })
				);
			}
			moneySummary = summary;
			upcomingMeetingItems = upcoming ? upcoming.data.map(toMeetingListItem) : [];
		} finally {
			if (!isStale(epoch)) loadingPulse = false;
		}
	}

	function onSwitchOrg(orgId: string) {
		switchError = null;
		busy = true;
		resetOrgState();
		session.selectOrg(orgId);
		onSwitchNavigate?.(orgId);
		busy = false;
	}

	async function onValidCreate(data: OrganisationCreateData): Promise<boolean> {
		createError = null;
		try {
			const result = await api.organisations.create(toOrganisationCreateBody(data));
			const membership = membershipFromCreateResult(result);
			session.setMemberships([...session.memberships, membership]);
			resetOrgState();
			session.selectOrg(membership.org_id);
			onSwitchNavigate?.(membership.org_id);
			return true;
		} catch (error) {
			createError = sharedUserMessage(error, 'Could not create organisation — try again.');
			return false;
		}
	}

	function handleAskPrompt(prompt: string) {
		void chatRef?.sendPrompt(prompt);
	}

	$effect(() => {
		void session.selectedOrgId;
		void session.cacheGeneration;
		untrack(() => void loadPulse());
	});
</script>

{#if currentOrgId}
	<div class={className} data-testid="dashboard-home-page">
		<AppShell
			{currentOrgId}
			memberships={session.memberships}
			{orgName}
			{navGroups}
			minimalChrome={true}
			{switchError}
			{busy}
			{createError}
			{onSwitchOrg}
			{onLogout}
			{onValidCreate}
		>
			<div class="flex min-h-0 flex-1 flex-col overflow-hidden">
				<CommandCenterPulse
					{stats}
					{attentionItems}
					{openTasks}
					overdueTaskCount={overdueTasks.length}
					{upcomingMeetings}
					financialOnly={isBillingRole}
					loading={loadingPulse}
					bind:collapsed={pulseCollapsed}
					onAskPrompt={handleAskPrompt}
					onRefresh={() => void loadPulse()}
				/>

				{#key currentOrgId}
					<AssistantChat
						bind:this={chatRef}
						{api}
						orgId={currentOrgId}
						{orgName}
						currency={orgCurrency}
						timezone={orgTimezone}
						membershipId={currentMembershipId}
						{role}
						starterPrompts={isBillingRole ? ACCOUNTANT_STARTERS : undefined}
						onDataMutated={() => void loadPulse()}
						class="min-h-0 flex-1"
					/>
				{/key}
			</div>
		</AppShell>
	</div>
{:else}
	<div class="p-6" data-testid="dashboard-home-page">
		<p class="text-sm text-destructive" role="alert">
			Select an organisation before opening Headquarters.
		</p>
	</div>
{/if}
