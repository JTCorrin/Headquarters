<script lang="ts">
	import {
		calendarConnectionLabel,
		calendarProviderDisplayName,
		type CalendarConnectionResource
	} from '$lib/schemas/calendar-connection.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import StatusBadge from './status-badge.svelte';
	import { cn } from '$lib/utils.js';

	export interface ProfileCalendarFormProps {
		provider?: 'google' | 'microsoft';
		connection?: CalendarConnectionResource | null;
		/** True when another provider is the active push connection (XOR). */
		otherProviderActive?: boolean;
		/** Display label of the currently active other provider, when known. */
		activeProviderLabel?: string | null;
		connectError?: string | null;
		/** False for readonly — status still visible. */
		canEdit?: boolean;
		class?: string;
		onConnect?: () => boolean | void | Promise<boolean | void>;
		onDisconnect?: () => boolean | void | Promise<boolean | void>;
	}

	let {
		provider = 'google',
		connection = null,
		otherProviderActive = false,
		activeProviderLabel = null,
		connectError = null,
		canEdit = true,
		class: className,
		onConnect,
		onDisconnect
	}: ProfileCalendarFormProps = $props();

	let pendingConnect = $state(false);
	let pendingDisconnect = $state(false);

	const isMicrosoft = $derived(provider === 'microsoft');
	const title = $derived(isMicrosoft ? 'Microsoft 365 / Outlook Calendar' : 'Google Calendar');
	const shortName = $derived(isMicrosoft ? 'Microsoft' : 'Google');
	const connectButtonLabel = $derived(
		isMicrosoft ? 'Sign in with Microsoft 365' : 'Connect Google Calendar'
	);
	const testIdPrefix = $derived(isMicrosoft ? 'microsoft-' : '');
	const otherLabel = $derived(
		activeProviderLabel ?? calendarProviderDisplayName(isMicrosoft ? 'google' : 'caldav')
	);

	const status = $derived(connection?.status ?? 'disconnected');
	const connected = $derived(status === 'connected' && Boolean(connection?.credentials_configured));
	const busy = $derived(pendingConnect || pendingDisconnect);
	const statusLabel = $derived(
		status === 'connected'
			? 'Connected'
			: status === 'pending'
				? 'Pending'
				: status === 'error'
					? 'Error'
					: 'Disconnected'
	);

	async function handleConnect() {
		if (pendingConnect || !onConnect) return;
		pendingConnect = true;
		try {
			await onConnect();
		} finally {
			pendingConnect = false;
		}
	}

	async function handleDisconnect() {
		if (pendingDisconnect || !onDisconnect) return;
		pendingDisconnect = true;
		try {
			await onDisconnect();
		} finally {
			pendingDisconnect = false;
		}
	}
</script>

<div
	class={cn('space-y-4 rounded-2xl border border-border bg-card p-4 md:p-5', className)}
	data-testid={isMicrosoft ? 'profile-microsoft-calendar-form' : 'profile-calendar-form'}
>
	<div class="flex flex-wrap items-start justify-between gap-3">
		<div class="min-w-0 space-y-1">
			<p class="font-medium">{title}</p>
			<p
				class="text-sm text-muted-foreground"
				data-testid={`${testIdPrefix}calendar-connection-label`}
			>
				{connection ? calendarConnectionLabel(connection) : 'Not connected'}
			</p>
		</div>
		<span data-testid={`${testIdPrefix}calendar-connection-status`}>
			<StatusBadge status={statusLabel} />
		</span>
	</div>

	<p class="text-sm text-muted-foreground">
		Headquarters meetings stay the source of truth. When {shortName} is the active sync, create/update/delete
		pushes to your {isMicrosoft ? 'Microsoft 365 / Outlook calendar' : 'Google Calendar'}. Tokens
		never appear here.
	</p>

	{#if otherProviderActive && !connected}
		<p
			class="text-xs text-muted-foreground"
			data-testid={isMicrosoft ? 'calendar-microsoft-xor-note' : 'calendar-google-xor-note'}
		>
			{otherLabel} is the active sync. Connecting {shortName} disables {otherLabel} push until you reconnect
			it.
		</p>
	{/if}

	{#if connectError}
		<p
			class="text-sm text-destructive"
			role="alert"
			data-testid={`${testIdPrefix}calendar-connect-error`}
		>
			{connectError}
		</p>
	{/if}

	{#if canEdit}
		<div class="flex flex-wrap gap-2">
			{#if connected}
				<Button
					type="button"
					variant="outline"
					disabled={busy}
					data-testid={`${testIdPrefix}calendar-disconnect`}
					onclick={handleDisconnect}
				>
					{pendingDisconnect ? 'Disconnecting…' : 'Disconnect'}
				</Button>
			{:else}
				<Button
					type="button"
					disabled={busy || !onConnect}
					data-testid={`${testIdPrefix}calendar-connect`}
					onclick={handleConnect}
				>
					{pendingConnect ? 'Redirecting…' : connectButtonLabel}
				</Button>
			{/if}
		</div>
	{:else}
		<p class="text-sm text-muted-foreground" data-testid={`${testIdPrefix}calendar-readonly-note`}>
			Ask an owner, admin, or member to connect a personal calendar for push sync.
		</p>
	{/if}
</div>
