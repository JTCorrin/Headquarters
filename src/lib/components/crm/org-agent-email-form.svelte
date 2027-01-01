<script lang="ts">
	import { untrack } from 'svelte';
	import type { SuperForm } from 'sveltekit-superforms';
	import {
		applyOrgAgentEmailPreset,
		orgAgentEmailPresets,
		orgAgentEmailSecurityOptions,
		type OrgAgentEmailAccountResource,
		type OrgAgentEmailActionFeedback,
		type OrgAgentEmailFormData,
		type OrgAgentEmailPreset,
		type OrgAgentEmailRunResource
	} from '$lib/schemas/org-agent-email.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Label } from '$lib/components/ui/label/index.js';
	import * as Select from '$lib/components/ui/select/index.js';
	import { Textarea } from '$lib/components/ui/textarea/index.js';
	import StatusBadge from './status-badge.svelte';
	import { cn } from '$lib/utils.js';

	export interface OrgAgentEmailFormProps {
		form: SuperForm<OrgAgentEmailFormData>;
		account?: OrgAgentEmailAccountResource | null;
		runs?: OrgAgentEmailRunResource[];
		canEdit: boolean;
		submitLabel?: string;
		class?: string;
		onValidSubmit?: () => boolean | void | Promise<boolean | void>;
		onTest?: () =>
			| OrgAgentEmailActionFeedback
			| false
			| void
			| Promise<OrgAgentEmailActionFeedback | false | void>;
		onSync?: () =>
			| OrgAgentEmailActionFeedback
			| false
			| void
			| Promise<OrgAgentEmailActionFeedback | false | void>;
		onDisconnect?: () => boolean | void | Promise<boolean | void>;
		onOAuthConnect?: (
			provider: 'microsoft' | 'google'
		) =>
			| OrgAgentEmailActionFeedback
			| false
			| void
			| Promise<OrgAgentEmailActionFeedback | false | void>;
	}

	let {
		form,
		account = null,
		runs = [],
		canEdit,
		submitLabel = 'Save',
		class: className,
		onValidSubmit,
		onTest,
		onSync,
		onDisconnect,
		onOAuthConnect
	}: OrgAgentEmailFormProps = $props();

	const formData = untrack(() => form.form);
	const errors = untrack(() => form.errors);
	const enhance = untrack(() => form.enhance);
	const submitting = untrack(() => form.submitting);

	let pendingSubmit = $state(false);
	let pendingTest = $state(false);
	let pendingSync = $state(false);
	let pendingDisconnect = $state(false);
	let pendingOAuth = $state<'microsoft' | 'google' | null>(null);
	let actionFeedback = $state<OrgAgentEmailActionFeedback | null>(null);
	let submitLock = false;

	const busy = $derived(
		$submitting ||
			pendingSubmit ||
			pendingTest ||
			pendingSync ||
			pendingDisconnect ||
			pendingOAuth !== null
	);
	const fieldsDisabled = $derived(busy || !canEdit);
	const isOAuthConnected = $derived(account?.auth_mode === 'oauth');
	const oauthProviderLabel = $derived(
		account?.oauth_provider === 'microsoft'
			? 'Microsoft 365'
			: account?.oauth_provider === 'google'
				? 'Google'
				: null
	);

	const presetLabels: Record<OrgAgentEmailPreset, string> = {
		gmail: 'Gmail',
		outlook: 'Outlook / Microsoft 365',
		custom: 'Custom'
	};

	const securityLabels: Record<(typeof orgAgentEmailSecurityOptions)[number], string> = {
		tls: 'SSL/TLS',
		starttls: 'STARTTLS',
		none: 'None'
	};

	const presetLabel = $derived(presetLabels[$formData.preset] ?? 'Preset');
	const smtpSecurityLabel = $derived(securityLabels[$formData.smtpSecurity] ?? 'Security');
	const imapSecurityLabel = $derived(securityLabels[$formData.imapSecurity] ?? 'Security');

	let lastAppliedPreset = $state<OrgAgentEmailPreset | null>(null);

	$effect(() => {
		const preset = $formData.preset;
		if (lastAppliedPreset === null) {
			lastAppliedPreset = preset;
			return;
		}
		if (preset === lastAppliedPreset) return;
		lastAppliedPreset = preset;
		formData.update((current) => applyOrgAgentEmailPreset(current, preset));
	});

	async function handleTest() {
		if (pendingTest || !onTest || !canEdit) return;
		pendingTest = true;
		actionFeedback = null;
		try {
			const result = await onTest();
			if (result && typeof result === 'object' && 'ok' in result) {
				actionFeedback = result;
			}
		} finally {
			pendingTest = false;
		}
	}

	async function handleSync() {
		if (pendingSync || !onSync || !canEdit) return;
		pendingSync = true;
		actionFeedback = null;
		try {
			const result = await onSync();
			if (result && typeof result === 'object' && 'ok' in result) {
				actionFeedback = result;
			}
		} finally {
			pendingSync = false;
		}
	}

	async function handleDisconnect() {
		if (pendingDisconnect || !onDisconnect || !canEdit) return;
		pendingDisconnect = true;
		actionFeedback = null;
		try {
			await onDisconnect();
		} finally {
			pendingDisconnect = false;
		}
	}

	async function handleOAuthConnect(provider: 'microsoft' | 'google') {
		if (pendingOAuth || !onOAuthConnect || !canEdit) return;
		pendingOAuth = provider;
		actionFeedback = null;
		try {
			const result = await onOAuthConnect(provider);
			if (result && typeof result === 'object' && 'ok' in result) {
				actionFeedback = result;
			}
		} finally {
			pendingOAuth = null;
		}
	}

	function runStatusBadge(status: OrgAgentEmailRunResource['status']): string {
		switch (status) {
			case 'pending_review':
				return 'Pending review';
			case 'denied':
				return 'Denied';
			case 'sending':
				return 'Sending';
			case 'delivery_unknown':
				return 'Delivery unconfirmed';
			case 'sent':
				return 'Sent';
			case 'replied':
				return 'Replied';
			case 'ignored':
				return 'Ignored';
			case 'failed':
				return 'Error';
			default:
				return 'Running';
		}
	}
</script>

<div class={cn('space-y-6', className)}>
	<form
		method="POST"
		class="space-y-4 rounded-3xl border p-5"
		data-testid="org-agent-email-form"
		use:enhance={{
			async onUpdate({ form: validated }) {
				if (!validated.valid) return;
				if (submitLock || !canEdit) return false;
				submitLock = true;
				pendingSubmit = true;
				actionFeedback = null;
				try {
					return await onValidSubmit?.();
				} catch {
					return false;
				} finally {
					submitLock = false;
					pendingSubmit = false;
				}
			}
		}}
	>
		<input type="hidden" name="preset" value={$formData.preset} />
		<input type="hidden" name="smtpSecurity" value={$formData.smtpSecurity} />
		<input type="hidden" name="imapSecurity" value={$formData.imapSecurity} />

		{#if account}
			<div class="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
				<div class="flex flex-wrap items-center gap-2" data-testid="org-agent-email-status">
					{#if account.status === 'active'}
						<StatusBadge status="Connected" />
					{:else if account.status === 'error'}
						<StatusBadge status="Error" />
					{:else}
						<StatusBadge status="Not connected" />
					{/if}
					<span>{account.email_address}</span>
					{#if account.last_tested_at}
						<span>· tested {account.last_tested_at}</span>
					{/if}
					{#if account.inbound_enabled && account.last_synced_at}
						<span>· synced {account.last_synced_at}</span>
					{/if}
				</div>
			</div>
		{/if}

		{#if isOAuthConnected}
			<p class="text-xs text-muted-foreground" data-testid="org-agent-email-oauth-status">
				Connected via {oauthProviderLabel ?? 'OAuth'} (XOAUTH2) — no app password required. You can still
				update display name, inbound reactions, or instructions below.
			</p>
		{:else if account?.smtp_credentials_configured}
			<p class="text-xs text-muted-foreground" data-testid="org-agent-email-credentials-saved">
				SMTP password saved — leave blank to keep it, or enter a new password to replace.
			</p>
		{/if}

		{#if onOAuthConnect && canEdit}
			<div
				class="space-y-2.5 rounded-2xl border bg-muted/30 p-3.5"
				data-testid="org-agent-email-oauth-connect"
			>
				<div>
					<p class="text-sm font-medium">
						{isOAuthConnected ? 'Reconnect mailbox with OAuth' : 'Quick connect (recommended)'}
					</p>
					<p class="text-xs text-muted-foreground">
						Sign in directly as your agent mailbox (for example <code>robot@yourdomain.com</code>)
						without needing an app password.
					</p>
				</div>
				<div class="flex flex-wrap gap-2">
					<Button
						type="button"
						variant="outline"
						disabled={fieldsDisabled}
						onclick={() => handleOAuthConnect('microsoft')}
						data-testid="org-agent-email-oauth-microsoft"
					>
						<svg class="size-4" viewBox="0 0 21 21" aria-hidden="true" focusable="false">
							<path fill="#f25022" d="M1 1h9v9H1z" />
							<path fill="#00a4ef" d="M11 1h9v9h-9z" />
							<path fill="#7fba00" d="M1 11h9v9H1z" />
							<path fill="#ffb900" d="M11 11h9v9h-9z" />
						</svg>
						{pendingOAuth === 'microsoft' ? 'Connecting Microsoft…' : 'Sign in with Microsoft 365'}
					</Button>
					<Button
						type="button"
						variant="outline"
						disabled={fieldsDisabled}
						onclick={() => handleOAuthConnect('google')}
						data-testid="org-agent-email-oauth-google"
					>
						<svg class="size-4" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
							<path
								fill="#4285F4"
								d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
							/>
							<path
								fill="#34A853"
								d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
							/>
							<path
								fill="#FBBC05"
								d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
							/>
							<path
								fill="#EA4335"
								d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
							/>
						</svg>
						{pendingOAuth === 'google' ? 'Connecting Google…' : 'Sign in with Google'}
					</Button>
				</div>
			</div>
		{/if}

		{#if account?.last_error_message || account?.last_error_code}
			<p class="text-xs text-destructive" role="alert">
				{account.last_error_message ?? account.last_error_code}
			</p>
		{/if}

		{#if account?.last_sync_error_message || account?.last_sync_error_code}
			<p class="text-xs text-destructive" role="alert">
				Last inbound sync error: {account.last_sync_error_message ?? account.last_sync_error_code}
			</p>
		{/if}

		<div class="space-y-2">
			<Label for="org-agent-email-preset">Provider preset</Label>
			<Select.Root type="single" bind:value={$formData.preset} disabled={fieldsDisabled}>
				<Select.Trigger
					id="org-agent-email-preset"
					class="w-full sm:w-64"
					data-testid="org-agent-email-preset"
				>
					{presetLabel}
				</Select.Trigger>
				<Select.Content>
					{#each orgAgentEmailPresets as preset (preset)}
						<Select.Item value={preset} label={presetLabels[preset]}>
							{presetLabels[preset]}
						</Select.Item>
					{/each}
				</Select.Content>
			</Select.Root>
		</div>

		<div class="grid gap-4 sm:grid-cols-2">
			<div class="space-y-2">
				<Label for="org-agent-email-address">Agent email address</Label>
				<Input
					id="org-agent-email-address"
					name="emailAddress"
					type="email"
					placeholder="assistant@yourcompany.com"
					disabled={fieldsDisabled}
					bind:value={$formData.emailAddress}
					data-testid="org-agent-email-address"
				/>
				{#if $errors.emailAddress?.[0]}
					<p class="text-xs text-destructive">{$errors.emailAddress[0]}</p>
				{/if}
			</div>

			<div class="space-y-2">
				<Label for="org-agent-email-display-name">Display name</Label>
				<Input
					id="org-agent-email-display-name"
					name="displayName"
					placeholder="Headquarters Assistant"
					disabled={fieldsDisabled}
					bind:value={$formData.displayName}
					data-testid="org-agent-email-display-name"
				/>
				{#if $errors.displayName?.[0]}
					<p class="text-xs text-destructive">{$errors.displayName[0]}</p>
				{/if}
			</div>
		</div>

		<div class="space-y-2">
			<Label for="org-agent-email-reply-to">Reply-to address (optional)</Label>
			<Input
				id="org-agent-email-reply-to"
				name="replyTo"
				type="email"
				placeholder="Defaults to agent email address"
				disabled={fieldsDisabled}
				bind:value={$formData.replyTo}
				data-testid="org-agent-email-reply-to"
			/>
			{#if $errors.replyTo?.[0]}
				<p class="text-xs text-destructive">{$errors.replyTo[0]}</p>
			{/if}
		</div>

		<div class="space-y-3 border-t pt-4">
			<div>
				<h3 class="text-sm font-semibold">Outbound SMTP</h3>
				<p class="text-xs text-muted-foreground">
					Emails to active organisation colleagues or yourself send automatically from chat. Emails
					to external recipients always ask for inline approval first.
				</p>
			</div>

			<div class="grid gap-4 sm:grid-cols-3">
				<div class="space-y-2 sm:col-span-2">
					<Label for="org-agent-email-smtp-host">SMTP host</Label>
					<Input
						id="org-agent-email-smtp-host"
						name="smtpHost"
						placeholder="smtp.example.com"
						disabled={fieldsDisabled}
						bind:value={$formData.smtpHost}
						data-testid="org-agent-email-smtp-host"
					/>
					{#if $errors.smtpHost?.[0]}
						<p class="text-xs text-destructive">{$errors.smtpHost[0]}</p>
					{/if}
				</div>

				<div class="space-y-2">
					<Label for="org-agent-email-smtp-port">SMTP port</Label>
					<Input
						id="org-agent-email-smtp-port"
						name="smtpPort"
						inputmode="numeric"
						disabled={fieldsDisabled}
						bind:value={$formData.smtpPort}
						data-testid="org-agent-email-smtp-port"
					/>
					{#if $errors.smtpPort?.[0]}
						<p class="text-xs text-destructive">{$errors.smtpPort[0]}</p>
					{/if}
				</div>
			</div>

			<div class="grid gap-4 sm:grid-cols-3">
				<div class="space-y-2">
					<Label for="org-agent-email-smtp-security">SMTP security</Label>
					<Select.Root type="single" bind:value={$formData.smtpSecurity} disabled={fieldsDisabled}>
						<Select.Trigger
							id="org-agent-email-smtp-security"
							class="w-full"
							data-testid="org-agent-email-smtp-security"
						>
							{smtpSecurityLabel}
						</Select.Trigger>
						<Select.Content>
							{#each orgAgentEmailSecurityOptions as opt (opt)}
								<Select.Item value={opt} label={securityLabels[opt]}>
									{securityLabels[opt]}
								</Select.Item>
							{/each}
						</Select.Content>
					</Select.Root>
				</div>

				<div class="space-y-2">
					<Label for="org-agent-email-smtp-username">SMTP username</Label>
					<Input
						id="org-agent-email-smtp-username"
						name="smtpUsername"
						disabled={fieldsDisabled}
						bind:value={$formData.smtpUsername}
						data-testid="org-agent-email-smtp-username"
					/>
					{#if $errors.smtpUsername?.[0]}
						<p class="text-xs text-destructive">{$errors.smtpUsername[0]}</p>
					{/if}
				</div>

				{#if !isOAuthConnected}
					<div class="space-y-2">
						<Label for="org-agent-email-smtp-password">SMTP password</Label>
						<Input
							id="org-agent-email-smtp-password"
							name="smtpPassword"
							type="password"
							autocomplete="new-password"
							placeholder={account?.smtp_credentials_configured
								? '•••••••• (saved)'
								: 'App password'}
							disabled={fieldsDisabled}
							bind:value={$formData.smtpPassword}
							data-testid="org-agent-email-smtp-password"
						/>
						{#if $errors.smtpPassword?.[0]}
							<p class="text-xs text-destructive">{$errors.smtpPassword[0]}</p>
						{/if}
					</div>
				{/if}
			</div>
		</div>

		<div class="space-y-3 border-t pt-4">
			<label class="flex items-start gap-2.5 text-sm">
				<input
					type="checkbox"
					name="inboundEnabled"
					class="mt-0.5 size-4 rounded border-border"
					disabled={fieldsDisabled}
					bind:checked={$formData.inboundEnabled}
					data-testid="org-agent-email-inbound-enabled"
				/>
				<span class="space-y-0.5">
					<span class="block font-semibold">React to incoming emails (IMAP)</span>
					<span class="block text-xs text-muted-foreground">
						The agent replies automatically only to active members. A requested invoice PDF goes
						only to the requesting member and leaves the invoice status unchanged. External messages
						require review before any reply. Automated senders are ignored.
					</span>
				</span>
			</label>

			{#if $formData.inboundEnabled}
				<div class="space-y-4 rounded-2xl bg-muted/30 p-4">
					<div class="grid gap-4 sm:grid-cols-3">
						<div class="space-y-2 sm:col-span-2">
							<Label for="org-agent-email-imap-host">IMAP host</Label>
							<Input
								id="org-agent-email-imap-host"
								name="imapHost"
								placeholder="imap.example.com"
								disabled={fieldsDisabled}
								bind:value={$formData.imapHost}
								data-testid="org-agent-email-imap-host"
							/>
							{#if $errors.imapHost?.[0]}
								<p class="text-xs text-destructive">{$errors.imapHost[0]}</p>
							{/if}
						</div>

						<div class="space-y-2">
							<Label for="org-agent-email-imap-port">IMAP port</Label>
							<Input
								id="org-agent-email-imap-port"
								name="imapPort"
								inputmode="numeric"
								disabled={fieldsDisabled}
								bind:value={$formData.imapPort}
								data-testid="org-agent-email-imap-port"
							/>
							{#if $errors.imapPort?.[0]}
								<p class="text-xs text-destructive">{$errors.imapPort[0]}</p>
							{/if}
						</div>
					</div>

					<div class="grid gap-4 sm:grid-cols-3">
						<div class="space-y-2">
							<Label for="org-agent-email-imap-security">IMAP security</Label>
							<Select.Root
								type="single"
								bind:value={$formData.imapSecurity}
								disabled={fieldsDisabled}
							>
								<Select.Trigger
									id="org-agent-email-imap-security"
									class="w-full"
									data-testid="org-agent-email-imap-security"
								>
									{imapSecurityLabel}
								</Select.Trigger>
								<Select.Content>
									{#each orgAgentEmailSecurityOptions as opt (opt)}
										<Select.Item value={opt} label={securityLabels[opt]}>
											{securityLabels[opt]}
										</Select.Item>
									{/each}
								</Select.Content>
							</Select.Root>
						</div>

						<div class="space-y-2">
							<Label for="org-agent-email-imap-username">IMAP username (optional)</Label>
							<Input
								id="org-agent-email-imap-username"
								name="imapUsername"
								placeholder="Defaults to SMTP username"
								disabled={fieldsDisabled}
								bind:value={$formData.imapUsername}
								data-testid="org-agent-email-imap-username"
							/>
						</div>

						{#if !isOAuthConnected}
							<div class="space-y-2">
								<Label for="org-agent-email-imap-password">IMAP password (optional)</Label>
								<Input
									id="org-agent-email-imap-password"
									name="imapPassword"
									type="password"
									autocomplete="new-password"
									placeholder={account?.imap_has_separate_password
										? '•••••••• (saved)'
										: 'Defaults to SMTP password'}
									disabled={fieldsDisabled}
									bind:value={$formData.imapPassword}
									data-testid="org-agent-email-imap-password"
								/>
							</div>
						{/if}
					</div>

					<div class="grid gap-4 sm:grid-cols-3">
						<div class="space-y-2">
							<Label for="org-agent-email-sync-interval">Poll interval (minutes)</Label>
							<Input
								id="org-agent-email-sync-interval"
								name="syncIntervalMinutes"
								inputmode="numeric"
								disabled={fieldsDisabled}
								bind:value={$formData.syncIntervalMinutes}
								data-testid="org-agent-email-sync-interval"
							/>
							{#if $errors.syncIntervalMinutes?.[0]}
								<p class="text-xs text-destructive">{$errors.syncIntervalMinutes[0]}</p>
							{/if}
						</div>

						<div class="space-y-2 sm:col-span-2">
							<Label for="org-agent-email-instructions">
								Inbound reply instructions (optional)
							</Label>
							<Textarea
								id="org-agent-email-instructions"
								name="inboundInstructions"
								rows={2}
								placeholder="Optional tone, sign-off, or escalation guidelines for email replies."
								disabled={fieldsDisabled}
								bind:value={$formData.inboundInstructions}
								data-testid="org-agent-email-instructions"
							/>
							{#if $errors.inboundInstructions?.[0]}
								<p class="text-xs text-destructive">{$errors.inboundInstructions[0]}</p>
							{/if}
						</div>
					</div>
				</div>
			{/if}
		</div>

		{#if actionFeedback}
			<p
				class={cn(
					'text-xs',
					actionFeedback.ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-destructive'
				)}
				role="status"
				data-testid="org-agent-email-feedback"
			>
				{actionFeedback.message}
			</p>
		{/if}

		<div class="flex flex-wrap items-center gap-2 pt-2">
			<Button type="submit" disabled={fieldsDisabled} data-testid="org-agent-email-save">
				{pendingSubmit ? 'Saving…' : submitLabel}
			</Button>
			{#if account}
				<Button
					type="button"
					variant="outline"
					disabled={fieldsDisabled}
					onclick={handleTest}
					data-testid="org-agent-email-test"
				>
					{pendingTest ? 'Testing…' : 'Test connection'}
				</Button>
				{#if account.inbound_enabled && account.status === 'active'}
					<Button
						type="button"
						variant="outline"
						disabled={fieldsDisabled}
						onclick={handleSync}
						data-testid="org-agent-email-sync"
					>
						{pendingSync ? 'Checking inbox…' : 'Sync now'}
					</Button>
				{/if}
				<Button
					type="button"
					variant="ghost"
					class="text-destructive hover:bg-destructive/10 hover:text-destructive"
					disabled={fieldsDisabled}
					onclick={handleDisconnect}
					data-testid="org-agent-email-disconnect"
				>
					{pendingDisconnect ? 'Disconnecting…' : 'Disconnect'}
				</Button>
			{/if}
		</div>
	</form>

	{#if runs.length > 0}
		<div class="space-y-2" data-testid="org-agent-email-runs">
			<h3 class="text-sm font-semibold">Recent agent email activity</h3>
			<ul class="divide-y divide-border rounded-2xl border">
				{#each runs.slice(0, 10) as run (run.id)}
					<li class="flex flex-wrap items-start justify-between gap-2 px-4 py-2.5 text-xs">
						<div class="min-w-0 space-y-0.5">
							<div class="flex flex-wrap items-center gap-2">
								<span class="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase">
									{run.direction}
								</span>
								<span class="truncate font-medium">
									{run.subject || '(no subject)'}
								</span>
							</div>
							<p class="text-muted-foreground">
								{#if run.direction === 'inbound'}
									From {run.sender_email ?? 'unknown'}
								{:else}
									To {run.recipient_emails.join(', ')}
								{/if}
								{#if run.tool_calls_used.length > 0}
									· tools: {run.tool_calls_used.join(', ')}
								{/if}
								{#if run.ignore_reason}
									· ignored ({run.ignore_reason})
								{/if}
								{#if run.error_message}
									· <span class="text-destructive">{run.error_message}</span>
								{/if}
							</p>
						</div>
						<StatusBadge status={runStatusBadge(run.status)} />
					</li>
				{/each}
			</ul>
		</div>
	{/if}
</div>
