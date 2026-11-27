<script lang="ts">
	import { resolve } from '$app/paths';
	import { getContext, type Snippet } from 'svelte';
	import { HOSTED_BILLING_CONTEXT } from '$lib/hosted/context.js';
	const hostedBilling = getContext<boolean | undefined>(HOSTED_BILLING_CONTEXT);
	import { get } from 'svelte/store';
	import { defaults, superForm } from 'sveltekit-superforms';
	import { zod4 } from 'sveltekit-superforms/adapters';
	import type { ApiV1Client } from '$lib/api/v1/client.js';
	import { getOptionalApiV1Client } from '$lib/api/v1/context.js';
	import {
		canAccessPersonalConfig,
		organisationCreateSchema,
		type MembershipRole,
		type OrganisationCreateData,
		type OrgMembershipSummary
	} from '$lib/schemas/organisation.js';
	import type { AppNavGroup } from './app-nav.svelte';
	import AppSidebarFrame from './app-sidebar-frame.svelte';
	import NotificationsBell from './notifications-bell.svelte';
	import OrgSwitcher from './org-switcher.svelte';
	import OrganisationCreateDrawer from './organisation-create-drawer.svelte';
	import WorkspacePagesToggle from './workspace-pages-toggle.svelte';
	import * as Sidebar from '$lib/components/ui/sidebar/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import SparklesIcon from '@lucide/svelte/icons/sparkles';
	import { cn } from '$lib/utils.js';

	export interface AppShellProps {
		currentOrgId: string;
		memberships: OrgMembershipSummary[];
		/** When set with navGroups, AppNav spans the full browser/window height. */
		orgName?: string;
		navGroups?: AppNavGroup[];
		/** Hide the heavy left sidebar by default and expose a clean Pages toggle in the header. */
		minimalChrome?: boolean;
		/** Optional override; defaults to layout ApiV1Client context when present. */
		api?: ApiV1Client | null;
		switchError?: string | null;
		busy?: boolean;
		createError?: string | null;
		class?: string;
		children?: Snippet;
		headerExtra?: Snippet;
		onSwitchOrg?: (orgId: string) => void;
		onLogout?: () => void | Promise<void>;
		onValidCreate?: (data: OrganisationCreateData) => boolean | void | Promise<boolean | void>;
	}

	let {
		currentOrgId,
		memberships,
		orgName,
		navGroups,
		minimalChrome = false,
		api = null,
		switchError = null,
		busy = false,
		createError = null,
		class: className,
		children,
		headerExtra,
		onSwitchOrg,
		onLogout,
		onValidCreate
	}: AppShellProps = $props();

	const resolvedApi = $derived(api ?? getOptionalApiV1Client());
	const membershipRole = $derived(
		(memberships.find((m) => m.org_id === currentOrgId)?.role ?? null) as MembershipRole | null
	);
	const showNotifications = $derived(
		Boolean(
			resolvedApi && currentOrgId && membershipRole && canAccessPersonalConfig(membershipRole)
		)
	);

	let createOpen = $state(false);

	const createForm = superForm(
		defaults(
			{
				name: '',
				slug: '',
				timezone: 'UTC',
				currency: 'GBP',
				locale: 'en-GB',
				country: 'GB'
			},
			zod4(organisationCreateSchema)
		),
		{
			validators: zod4(organisationCreateSchema),
			SPA: true,
			warnings: { duplicateId: false },
			applyAction: false,
			resetForm: false
		}
	);

	async function handleCreate(): Promise<boolean> {
		const data = get(createForm.form);
		const result = await onValidCreate?.(data);
		return result === false ? false : true;
	}

	let classicSidebarOpen = $state(false);

	const effectiveNavGroups = $derived(
		hostedBilling
			? [...(navGroups ?? []), { items: [{ label: 'Hosted billing', href: '/billing' }] }]
			: navGroups
	);

	const hasNav = $derived(Boolean(orgName && effectiveNavGroups && effectiveNavGroups.length > 0));
	const showNav = $derived(hasNav && (!minimalChrome || classicSidebarOpen));
</script>

<AppSidebarFrame
	{orgName}
	groups={effectiveNavGroups}
	{showNav}
	showTrigger={false}
	class={cn('h-svh overflow-hidden', className)}
	data-testid="app-shell"
>
	<header
		class="flex min-w-0 flex-wrap items-center gap-2 border-b px-3 py-2.5 sm:gap-3 sm:px-4"
		data-testid="app-shell-header"
	>
		{#if showNav}
			<Sidebar.Trigger class="shrink-0" data-testid="app-sidebar-trigger" />
		{:else if minimalChrome}
			<a
				href={resolve('/')}
				class="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-1 text-sm font-semibold tracking-tight hover:bg-muted/60"
			>
				<SparklesIcon class="size-4" />
				<span class="hidden sm:inline">Headquarters</span>
			</a>
		{/if}
		<OrgSwitcher
			class="max-w-full min-w-0 flex-1 sm:max-w-xs sm:flex-none"
			{currentOrgId}
			{memberships}
			{switchError}
			{busy}
			{onSwitchOrg}
			onCreateOrg={() => {
				createOpen = true;
			}}
		/>
		<div class="ms-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
			{#if !minimalChrome}
				<Button
					href="/"
					variant="ghost"
					size="sm"
					class="h-8 gap-1.5 rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground"
				>
					<SparklesIcon class="size-3.5" />
					<span class="hidden sm:inline">Assistant</span>
				</Button>
			{/if}
			{#if minimalChrome && hasNav && effectiveNavGroups}
				<WorkspacePagesToggle groups={effectiveNavGroups} bind:showSidebar={classicSidebarOpen} />
			{/if}
			{#if showNotifications && resolvedApi}
				<NotificationsBell api={resolvedApi} orgId={currentOrgId} />
			{/if}
			{#if headerExtra}
				{@render headerExtra()}
			{/if}
			{#if onLogout}
				<Button
					type="button"
					variant="outline"
					size="sm"
					onclick={async () => {
						await onLogout();
					}}
					data-testid="auth-logout"
				>
					<span class="hidden sm:inline">Log out</span>
					<span class="sm:hidden">Out</span>
				</Button>
			{/if}
		</div>
	</header>
	<main class="flex min-h-0 flex-1 flex-col overflow-auto" data-testid="app-shell-main">
		{#if children}
			{@render children()}
		{/if}
	</main>

	<OrganisationCreateDrawer
		form={createForm}
		bind:open={createOpen}
		{createError}
		onValidSubmit={handleCreate}
	/>
</AppSidebarFrame>
