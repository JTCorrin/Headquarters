<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import InboxIcon from '@lucide/svelte/icons/inbox';
	import RefreshIcon from '@lucide/svelte/icons/refresh-cw';
	import SendIcon from '@lucide/svelte/icons/send';
	import SparklesIcon from '@lucide/svelte/icons/sparkles';
	import type { OrgAgentEmailEndpoints } from '$lib/api/v1/endpoints/types.js';
	import type {
		AgentInboxAction,
		AgentInboxMessage,
		AgentInboxPage,
		AgentInboxSummary
	} from '$lib/api/v1/types.js';
	import { userMessage } from '$lib/api/v1/errors.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Textarea } from '$lib/components/ui/textarea/index.js';
	import PageHeader from './page-header.svelte';
	import StatusBadge from './status-badge.svelte';

	let { mailbox, dirty = $bindable(false) }: { mailbox: OrgAgentEmailEndpoints; dirty?: boolean } =
		$props();
	let view = $state<'pending' | 'history'>('pending');
	let offset = $state(0);
	let page = $state<AgentInboxPage>({ messages: [], total: 0 });
	let message = $state<AgentInboxMessage | null>(null);
	let reply = $state('');
	let confirmingDeny = $state(false);
	let busy = $state('');
	let error = $state('');
	let notice = $state('');
	let mobileDetail = $state(false);
	const labels: Record<AgentInboxSummary['status'], string> = {
		pending_review: 'Pending review',
		sending: 'Sending',
		denied: 'Denied',
		replied: 'Sent',
		delivery_unknown: 'Delivery unconfirmed'
	};
	const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
	function display(item: AgentInboxMessage | null) {
		message = item;
		reply = item?.reply_text ?? '';
		confirmingDeny = false;
		dirty = false;
	}
	function abandon() {
		return !dirty || window.confirm('Discard your unsaved reply?');
	}
	async function load(nextView = view, start = 0, success = '') {
		if (!abandon()) return;
		busy = 'loading';
		notice = success;
		error = '';
		view = nextView;
		offset = start;
		mobileDetail = false;
		display(null);
		page = { messages: [], total: 0 };
		try {
			page = await mailbox.inbox(view, offset);
			if (page.messages.length && window.matchMedia('(min-width: 768px)').matches) {
				display(await mailbox.message(page.messages[0].id));
			}
		} catch (e) {
			error = userMessage(e, 'Could not load the inbox.');
		} finally {
			busy = '';
		}
	}
	async function open(id: string) {
		if (message?.id === id) {
			mobileDetail = true;
			return;
		}
		if (!abandon()) return;
		busy = 'opening';
		notice = error = '';
		try {
			display(await mailbox.message(id));
			mobileDetail = true;
		} catch (e) {
			error = userMessage(e, 'Could not open this message.');
		} finally {
			busy = '';
		}
	}
	async function review(action: AgentInboxAction) {
		if (!message || busy) return;
		if (
			action === 'draft' &&
			reply.trim() &&
			!window.confirm('Replace this reply with a new AI draft?')
		)
			return;
		busy = action;
		notice = error = '';
		try {
			const result = await mailbox.review(
				message.id,
				message.review_version,
				action,
				action === 'approve' || action === 'save' ? reply.trim() : undefined
			);
			display(result);
			if (result.status !== 'pending_review') {
				const outcome =
					result.status === 'denied'
						? 'Denied. No email was sent.'
						: result.status === 'replied'
							? 'Reply sent to ' + result.sender_email + '.'
							: (result.error_message ?? 'Check delivery in History.');
				await load(
					'pending',
					page.messages.length === 1 ? Math.max(0, offset - 20) : offset,
					outcome
				);
			} else if (action === 'save') notice = 'Draft saved.';
		} catch (e) {
			error = userMessage(e, 'Could not complete the review.');
		} finally {
			busy = '';
		}
	}
	onMount(() => {
		void load();
	});
</script>

<div class="mx-auto w-full max-w-7xl space-y-5 px-4 py-6 md:px-8">
	<PageHeader
		title="Agent Inbox"
		description="External messages wait here until an owner or admin approves a reply."
	>
		{#snippet actions()}
			<Button variant="ghost" size="sm" href="{resolve('/org/integrations')}#agent-email"
				>Mailbox settings</Button
			>
			<Button variant="outline" size="sm" disabled={!!busy} onclick={() => load(view, offset)}
				><RefreshIcon class="size-4" />Refresh</Button
			>
		{/snippet}
	</PageHeader>
	<div class="flex items-center gap-1 border-b">
		{#each ['pending', 'history'] as const as tab (tab)}
			<button
				class="border-b-2 border-transparent px-3 py-2.5 text-sm font-medium text-muted-foreground aria-pressed:border-primary aria-pressed:text-foreground"
				aria-pressed={view === tab}
				disabled={!!busy}
				onclick={() => load(tab)}
			>
				{tab === 'pending' ? 'Pending review' : 'History'}
				{#if view === tab}<span class="ms-1 rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums"
						>{page.total}</span
					>{/if}
			</button>
		{/each}
	</div>
	{#if error}<p
			role="alert"
			class="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
		>
			{error}
		</p>{/if}
	{#if notice}<p role="status" class="rounded-xl bg-muted p-3 text-sm">{notice}</p>{/if}
	{#if busy === 'loading'}
		<p class="text-sm text-muted-foreground" role="status">Loading messages…</p>
	{:else if !page.messages.length && !error}
		<div class="flex flex-col items-center gap-2 rounded-2xl border px-4 py-20 text-center">
			<InboxIcon class="mb-2 size-8 text-muted-foreground" />
			<h2 class="font-semibold">
				{view === 'pending' ? 'No messages waiting for review' : 'No decisions yet'}
			</h2>
			<p class="text-sm text-muted-foreground">
				{view === 'pending'
					? 'New external emails appear here after the agent mailbox syncs.'
					: 'Approved and denied replies will appear here.'}
			</p>
			{#if offset}<Button variant="outline" onclick={() => load(view)}>First page</Button>{/if}
		</div>
	{:else if page.messages.length}
		<div
			class="grid min-w-0 overflow-hidden rounded-2xl border bg-card md:grid-cols-[minmax(16rem,32%)_1fr]"
		>
			<div class="min-w-0 divide-y md:border-r {mobileDetail ? 'max-md:hidden' : ''}">
				{#each page.messages as item (item.id)}
					<button
						class="block w-full min-w-0 border-l-[3px] border-l-transparent px-4 py-4 text-left hover:bg-muted/50 aria-[current=true]:border-l-primary aria-[current=true]:bg-muted"
						aria-current={message?.id === item.id}
						disabled={!!busy}
						onclick={() => open(item.id)}
					>
						<span class="block truncate text-sm font-semibold">{item.sender_email}</span>
						<span class="mt-1 block truncate text-sm">{item.subject || '(no subject)'}</span>
						<span
							class="mt-2 flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground"
						>
							{date.format(new Date(item.reviewed_at ?? item.created_at))}
							{#if view === 'history'}<StatusBadge status={labels[item.status]} />{/if}
						</span>
					</button>
				{/each}
				{#if page.total > 20}
					<div class="flex justify-between gap-2 p-3">
						<Button
							variant="outline"
							size="sm"
							disabled={!!busy || !offset}
							onclick={() => load(view, offset - 20)}>Previous</Button
						>
						<Button
							variant="outline"
							size="sm"
							disabled={!!busy || offset + 20 >= page.total}
							onclick={() => load(view, offset + 20)}>Next</Button
						>
					</div>
				{/if}
			</div>
			<article
				class="min-w-0 space-y-5 p-5 [overflow-wrap:anywhere] md:p-7 {!mobileDetail
					? 'max-md:hidden'
					: ''}"
			>
				<Button variant="ghost" size="sm" class="md:hidden" onclick={() => (mobileDetail = false)}
					>← Messages</Button
				>
				{#if message}
					<header class="space-y-2">
						<StatusBadge status={labels[message.status]} />
						<h2 class="text-xl font-semibold tracking-tight">
							{message.subject || '(no subject)'}
						</h2>
						<p class="text-sm">
							<bdi>{message.sender_email}</bdi>
							<span class="text-muted-foreground">to {message.recipient_emails[0]}</span>
						</p>
						<p class="text-xs text-muted-foreground">{date.format(new Date(message.created_at))}</p>
					</header>
					{#if message.inbox_body === null}
						<p class="text-sm text-muted-foreground">
							This email arrived before the Agent Inbox was enabled.
						</p>
						{#if message.status === 'pending_review'}
							<Button variant="outline" disabled={!!busy} onclick={() => review('recover')}
								>{busy === 'recover' ? 'Loading…' : 'Load from mailbox'}</Button
							>
						{/if}
					{:else}
						<div class="max-h-[45vh] overflow-auto text-sm leading-relaxed whitespace-pre-wrap">
							{message.inbox_body || 'No readable message text.'}
						</div>
						{#if message.inbox_truncated}<p class="text-sm text-amber-700 dark:text-amber-300">
								Message truncated. Check the original mailbox for the rest.
							</p>{/if}
					{/if}
					{#if message.status === 'pending_review'}
						<div class="space-y-3 border-t pt-5">
							{#if message.inbox_body !== null}
								<div class="flex flex-wrap items-center justify-between gap-2">
									<label for="agent-reply" class="text-sm font-semibold"
										>Reply to <bdi>{message.sender_email}</bdi></label
									>
									<Button
										size="sm"
										variant="outline"
										disabled={!!busy || confirmingDeny || !message.inbox_body.trim()}
										onclick={() => review('draft')}
									>
										<SparklesIcon class="size-4" />{busy === 'draft'
											? 'Drafting…'
											: 'Draft with AI'}
									</Button>
								</div>
								<Textarea
									id="agent-reply"
									class="min-h-40"
									placeholder="Write a reply or generate a draft…"
									maxlength={20000}
									disabled={!!busy || confirmingDeny}
									bind:value={reply}
									oninput={(event) =>
										(dirty = event.currentTarget.value !== (message?.reply_text ?? ''))}
								/>
								<p class="text-xs text-muted-foreground">
									Drafts are shared with other reviewers. Only the text above will be sent.
								</p>
							{/if}
							<div class="flex flex-wrap items-center gap-2">
								{#if confirmingDeny}
									<span class="me-auto text-sm">Close without replying?</span>
									<Button
										variant="outline"
										disabled={!!busy}
										onclick={() => (confirmingDeny = false)}>Cancel</Button
									>
									<Button variant="destructive" disabled={!!busy} onclick={() => review('deny')}
										>Confirm denial</Button
									>
								{:else}
									<Button
										variant="ghost"
										class="me-auto text-destructive"
										disabled={!!busy}
										onclick={() => (confirmingDeny = true)}>Deny</Button
									>
									{#if message.inbox_body !== null}
										<Button
											variant="outline"
											disabled={!!busy || !dirty || !reply.trim()}
											onclick={() => review('save')}>Save draft</Button
										>
										<Button disabled={!!busy || !reply.trim()} onclick={() => review('approve')}
											><SendIcon class="size-4" />{busy === 'approve'
												? 'Sending…'
												: 'Approve & Send'}</Button
										>
									{/if}
								{/if}
							</div>
						</div>
					{:else}
						<div class="space-y-3 border-t pt-5 text-sm">
							<p class="font-semibold">
								{message.status === 'denied' ? 'Denied' : 'Approved'} by {message.reviewer_name} · {date.format(
									new Date(message.reviewed_at!)
								)}
							</p>
							{#if message.error_message}<p role="alert" class="text-destructive">
									{message.error_message}
								</p>{/if}
							{#if message.status === 'denied'}<p>No reply was sent.</p>
							{:else}<div class="whitespace-pre-wrap">{message.reply_text}</div>{/if}
						</div>
					{/if}
				{/if}
			</article>
		</div>
	{/if}
</div>
