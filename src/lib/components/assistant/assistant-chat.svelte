<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { Chat } from '@ai-sdk/svelte';
	import {
		DefaultChatTransport,
		getToolOrDynamicToolName,
		isToolUIPart,
		lastAssistantMessageIsCompleteWithApprovalResponses,
		type UIMessage
	} from 'ai';
	import type { ActionHandler } from '@json-render/core';
	import { onMount, tick } from 'svelte';
	import { toast } from 'svelte-sonner';
	import type { ApiV1Client } from '$lib/api/v1/client.js';
	import type { ApiAssistantThread } from '$lib/api/v1/types.js';
	import { getAuthSession } from '$lib/auth/index.js';
	import {
		chunkMessagesForPersistence,
		compactMessagesForPersistence,
		compactMessagesForRequest,
		isMcpToolError,
		isMutatingTool
	} from '$lib/assistant/policy.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Popover from '$lib/components/ui/popover/index.js';
	import { cn } from '$lib/utils.js';
	import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
	import CalendarClockIcon from '@lucide/svelte/icons/calendar-clock';
	import HistoryIcon from '@lucide/svelte/icons/history';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import RotateCwIcon from '@lucide/svelte/icons/rotate-cw';
	import SparklesIcon from '@lucide/svelte/icons/sparkles';
	import SquareIcon from '@lucide/svelte/icons/square';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import WrenchIcon from '@lucide/svelte/icons/wrench';
	import AssistantJobsDrawer from './assistant-jobs-drawer.svelte';
	import AssistantMessage from './assistant-message.svelte';
	import { isSafeAppHref, isSafeExternalHref } from './ui/format.js';

	export interface AssistantStarterPrompt {
		label: string;
		prompt: string;
	}

	export interface AssistantChatProps {
		api: ApiV1Client;
		orgId: string;
		orgName: string;
		currency?: string;
		timezone?: string;
		membershipId?: string | null;
		role?: string;
		pageContext?: string | null;
		starterPrompts?: AssistantStarterPrompt[];
		onDataMutated?: () => void;
		class?: string;
	}

	const DEFAULT_STARTERS: AssistantStarterPrompt[] = [
		{
			label: 'Morning briefing',
			prompt:
				'Give me a morning briefing: money pulse, overdue items, today’s tasks, and upcoming meetings.'
		},
		{
			label: 'Who owes me money?',
			prompt:
				'Show me all unpaid and overdue invoices in a table with client names, due dates, and balances.'
		},
		{
			label: 'Cash vs booked chart',
			prompt:
				'Plot a line chart comparing monthly cash collected vs booked invoices and highlight any trends.'
		},
		{
			label: 'Pipeline health',
			prompt:
				'Summarize my active leads and quote pipeline with a chart and top deals to follow up on.'
		},
		{
			label: 'My tasks & meetings',
			prompt: 'Show my open tasks as an interactive checklist and my upcoming meetings.'
		},
		{
			label: 'Recent emails',
			prompt: 'Check my recent emails and highlight anything that needs a reply.'
		}
	];

	let {
		api,
		orgId,
		orgName,
		currency = 'GBP',
		timezone = 'UTC',
		membershipId = null,
		role = 'member',
		pageContext = null,
		starterPrompts = DEFAULT_STARTERS,
		onDataMutated,
		class: className
	}: AssistantChatProps = $props();

	const auth = getAuthSession();

	let input = $state('');
	let threads = $state<ApiAssistantThread[]>([]);
	let activeThreadId = $state<string | null>(null);
	let threadsOpen = $state(false);
	let jobsDrawerOpen = $state(false);
	let activeJobsCount = $state(0);
	let jobsDrawerRef = $state<AssistantJobsDrawer | null>(null);
	let loadingThreads = $state(false);

	const canScheduleJobs = $derived(role !== 'readonly' && role !== 'billing');
	let openingThread = $state(false);
	let providerNotConfigured = $state(false);
	let chatErrorMessage = $state<string | null>(null);
	let scrollContainer = $state<HTMLDivElement | null>(null);
	let textareaEl = $state<HTMLTextAreaElement | null>(null);

	const activeThreadTitle = $derived(
		activeThreadId ? (threads.find((t) => t.id === activeThreadId)?.title ?? null) : null
	);

	function rememberActiveThread(threadId: string | null) {
		try {
			const key = `hq:assistant:active-thread:${orgId}`;
			if (threadId) sessionStorage.setItem(key, threadId);
			else sessionStorage.removeItem(key);
		} catch {
			// Ignore storage errors in restricted browsing contexts.
		}
	}

	function readRememberedThread(): string | null {
		try {
			return sessionStorage.getItem(`hq:assistant:active-thread:${orgId}`);
		} catch {
			return null;
		}
	}

	function extractErrorInfo(error: unknown): { code?: string; message: string } {
		const raw = error instanceof Error ? error.message : String(error ?? 'Request failed');
		try {
			const parsed = JSON.parse(raw) as { error?: { code?: string; message?: string } };
			if (parsed?.error?.message) {
				return { code: parsed.error.code, message: parsed.error.message };
			}
		} catch {
			// Plain text error.
		}
		return { message: raw };
	}

	let persistEpoch = 0;
	let persistInFlight: Promise<void> | null = null;
	let pendingPersistMessages: UIMessage[] | null = null;
	let savedFingerprints: Record<string, string> = {};
	let lastSaveErrorToastAt = 0;

	function messageFingerprint(position: number, parts: unknown[]): string {
		try {
			return `${position}:${JSON.stringify(parts)}`;
		} catch {
			return `${position}:${Date.now()}`;
		}
	}

	async function persistSnapshot(messages: UIMessage[], epoch: number) {
		if (messages.length === 0 || epoch !== persistEpoch) return;
		const prepared = compactMessagesForPersistence(messages);
		if (prepared.length === 0) return;

		let threadId = activeThreadId;
		const firstUser = messages.find((m) => m.role === 'user');
		const firstText =
			firstUser?.parts
				?.filter((p): p is { type: 'text'; text: string } => p.type === 'text')
				.map((p) => p.text)
				.join(' ')
				.trim() ?? '';
		const autoTitle = firstText ? firstText.slice(0, 80) : 'New conversation';

		let isNewThread = false;
		if (!threadId) {
			const created = await api.assistantThreads.create(autoTitle);
			if (epoch !== persistEpoch) return;
			threadId = created.id;
			activeThreadId = created.id;
			rememberActiveThread(created.id);
			threads = [created, ...threads.filter((t) => t.id !== created.id)];
			isNewThread = true;
		} else {
			const nowIso = new Date().toISOString();
			const existing = threads.find((t) => t.id === threadId);
			if (existing) {
				threads = [
					{ ...existing, last_message_at: nowIso },
					...threads.filter((t) => t.id !== threadId)
				];
			}
		}

		const dirty = prepared.filter((msg) => {
			const key = `${threadId}:${msg.id}`;
			return savedFingerprints[key] !== messageFingerprint(msg.position, msg.parts);
		});
		if (dirty.length === 0) return;

		const existingThread = threads.find((t) => t.id === threadId);
		const titleToSave =
			isNewThread || !existingThread?.title || existingThread.title === 'New conversation'
				? autoTitle
				: undefined;

		const batches = chunkMessagesForPersistence(dirty);
		for (let i = 0; i < batches.length; i++) {
			if (epoch !== persistEpoch) return;
			const batch = batches[i]!;
			await api.assistantThreads.saveMessages(
				threadId,
				batch,
				i === batches.length - 1 ? titleToSave : undefined
			);
			for (const msg of batch) {
				savedFingerprints[`${threadId}:${msg.id}`] = messageFingerprint(msg.position, msg.parts);
			}
		}
	}

	function queuePersistMessages(messages: UIMessage[]) {
		if (messages.length === 0) return;
		pendingPersistMessages = $state.snapshot(messages) as UIMessage[];
		if (persistInFlight) return;

		const runLoop = async () => {
			while (pendingPersistMessages) {
				const snapshot = pendingPersistMessages;
				pendingPersistMessages = null;
				const epoch = persistEpoch;
				try {
					await persistSnapshot(snapshot, epoch);
				} catch (error) {
					console.error('Failed to persist assistant conversation', error);
					const now = Date.now();
					if (now - lastSaveErrorToastAt > 15_000) {
						lastSaveErrorToastAt = now;
						toast.error('Could not save conversation history.');
					}
				}
			}
		};

		persistInFlight = runLoop().finally(() => {
			persistInFlight = null;
			if (pendingPersistMessages) {
				queuePersistMessages(pendingPersistMessages);
			}
		});
	}

	const transport = new DefaultChatTransport({
		api: '/api/assistant/chat',
		headers: () => {
			const token = auth.accessToken;
			return {
				'x-org-id': orgId,
				...(token ? { authorization: `Bearer ${token}` } : {})
			};
		},
		body: () => ({
			orgId,
			orgName,
			currency,
			timezone,
			membershipId: membershipId ?? undefined,
			role,
			pageContext: pageContext ?? undefined
		}),
		prepareSendMessagesRequest: ({ id, messages, body, trigger, messageId }) => ({
			body: {
				...body,
				id,
				messages: compactMessagesForRequest(messages),
				trigger,
				messageId
			}
		})
	});

	const chat = new Chat({
		transport,
		sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
		onFinish: ({ message, isError, isAbort }) => {
			if (isAbort) return;
			if (!isError) {
				providerNotConfigured = false;
				chatErrorMessage = null;
			}
			const mutated = (message.parts ?? []).some((part) => {
				if (!isToolUIPart(part)) return false;
				const name = getToolOrDynamicToolName(part);
				const partState = 'state' in part ? String(part.state) : '';
				const partOutput = 'output' in part ? part.output : undefined;
				return (
					isMutatingTool(name) && partState === 'output-available' && !isMcpToolError(partOutput)
				);
			});
			if (mutated) {
				onDataMutated?.();
				if (canScheduleJobs) {
					void jobsDrawerRef?.refreshJobs();
				}
			}
			queuePersistMessages(chat.messages);
		},
		onError: (error) => {
			const info = extractErrorInfo(error);
			if (
				info.code === 'AI_PROVIDER_NOT_CONFIGURED' ||
				info.message.toLowerCase().includes('no ai provider is connected') ||
				info.message.toLowerCase().includes('no active ai integration')
			) {
				providerNotConfigured = true;
				chatErrorMessage = info.message;
			} else {
				chatErrorMessage = info.message;
			}
		}
	});

	const isBusy = $derived(chat.status === 'submitted' || chat.status === 'streaming');
	const isEmpty = $derived(chat.messages.length === 0);

	const hasFailedApprovalSubmission = $derived.by(() => {
		if (isBusy) return false;
		const last = chat.messages[chat.messages.length - 1];
		if (!last || last.role !== 'assistant') return false;
		let hasResponded = false;
		let hasPending = false;
		for (const part of last.parts ?? []) {
			if (!isToolUIPart(part)) continue;
			const partState = 'state' in part ? String(part.state) : '';
			if (partState === 'approval-responded') hasResponded = true;
			if (partState === 'approval-requested') hasPending = true;
		}
		return hasResponded && !hasPending;
	});

	async function scrollToBottom() {
		await tick();
		if (!scrollContainer) return;
		scrollContainer.scrollTop = scrollContainer.scrollHeight;
	}

	$effect(() => {
		void chat.messages.length;
		void chat.status;
		void scrollToBottom();
	});

	async function loadThreads() {
		loadingThreads = true;
		try {
			threads = await api.assistantThreads.list(25);
		} catch {
			threads = [];
		} finally {
			loadingThreads = false;
		}
	}

	async function openThread(threadId: string) {
		threadsOpen = false;
		if (isBusy) await chat.stop();
		persistEpoch++;
		pendingPersistMessages = null;
		openingThread = true;
		try {
			const detail = await api.assistantThreads.get(threadId);
			activeThreadId = detail.id;
			rememberActiveThread(detail.id);
			const loadedMessages: UIMessage[] = detail.messages.map((m) => ({
				id: m.id,
				role: m.role,
				parts: m.parts as UIMessage['parts']
			}));
			savedFingerprints = {};
			for (const msg of compactMessagesForPersistence(loadedMessages)) {
				savedFingerprints[`${detail.id}:${msg.id}`] = messageFingerprint(msg.position, msg.parts);
			}
			chat.messages = loadedMessages;
			chatErrorMessage = null;
			providerNotConfigured = false;
			void scrollToBottom();
		} catch {
			toast.error('Could not open that conversation.');
		} finally {
			openingThread = false;
		}
	}

	async function deleteThread(threadId: string, event: MouseEvent) {
		event.stopPropagation();
		try {
			await api.assistantThreads.remove(threadId);
			threads = threads.filter((t) => t.id !== threadId);
			if (activeThreadId === threadId) {
				startNewChat();
			}
		} catch {
			toast.error('Could not delete conversation.');
		}
	}

	export function startNewChat() {
		if (isBusy) void chat.stop();
		persistEpoch++;
		pendingPersistMessages = null;
		savedFingerprints = {};
		activeThreadId = null;
		rememberActiveThread(null);
		chat.messages = [];
		chatErrorMessage = null;
		providerNotConfigured = false;
		threadsOpen = false;
		textareaEl?.focus();
	}

	export async function sendPrompt(text: string) {
		const trimmed = text.trim();
		if (!trimmed || isBusy) return;
		chatErrorMessage = null;
		providerNotConfigured = false;
		input = '';
		resizeTextarea();
		await chat.sendMessage({ text: trimmed });
	}

	function handleFormSubmit(event: SubmitEvent) {
		event.preventDefault();
		void sendPrompt(input);
	}

	function handleKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter' && !event.shiftKey) {
			event.preventDefault();
			void sendPrompt(input);
		}
	}

	function resizeTextarea() {
		if (!textareaEl) return;
		textareaEl.style.height = 'auto';
		textareaEl.style.height = `${Math.min(180, textareaEl.scrollHeight)}px`;
	}

	const actionHandlers: Record<string, ActionHandler> = {
		ask_ai: async (params) => {
			const prompt = typeof params?.prompt === 'string' ? params.prompt : '';
			if (prompt.trim()) await sendPrompt(prompt);
		},
		navigate: async (params) => {
			const href = typeof params?.href === 'string' ? params.href : '';
			if (isSafeAppHref(href)) {
				queuePersistMessages(chat.messages);
				// eslint-disable-next-line svelte/no-navigation-without-resolve
				await goto(href);
			}
		},
		open_url: async (params) => {
			const href = typeof params?.href === 'string' ? params.href : '';
			if (isSafeExternalHref(href)) {
				window.open(href, '_blank', 'noopener,noreferrer');
			}
		},
		toggle_task: async (params) => {
			const id = typeof params?.id === 'string' ? params.id : '';
			const done = Boolean(params?.done);
			if (!id) return;
			let version =
				typeof params?.version === 'number' && Number.isInteger(params.version)
					? params.version
					: null;
			if (version === null) {
				const existing = await api.tasks.get(id);
				version = existing.data.version;
			}
			await api.tasks.update(id, { status: done ? 'done' : 'open' }, version);
			toast.success(done ? 'Task marked done' : 'Task reopened');
			onDataMutated?.();
		}
	};

	function handleNavigate(href: string) {
		if (isSafeAppHref(href)) {
			queuePersistMessages(chat.messages);
			// eslint-disable-next-line svelte/no-navigation-without-resolve
			void goto(href);
		}
	}

	function handleApproveTool(approvalId: string) {
		void chat.addToolApprovalResponse({ id: approvalId, approved: true });
	}

	function handleDenyTool(approvalId: string) {
		void chat.addToolApprovalResponse({
			id: approvalId,
			approved: false,
			reason: 'User declined this action.'
		});
	}

	async function handleApproveAllTools(approvalIds: string[]) {
		for (const approvalId of approvalIds) {
			await chat.addToolApprovalResponse({ id: approvalId, approved: true });
		}
	}

	async function handleDenyAllTools(approvalIds: string[]) {
		for (const approvalId of approvalIds) {
			await chat.addToolApprovalResponse({
				id: approvalId,
				approved: false,
				reason: 'User declined this action.'
			});
		}
	}

	function retryPendingApprovals() {
		if (isBusy) return;
		chatErrorMessage = null;
		providerNotConfigured = false;
		void chat.sendMessage(undefined);
	}

	$effect(() => {
		if (threadsOpen) {
			void loadThreads();
		}
	});

	let lastHandledQueryThread = $state<string | null>(null);

	$effect(() => {
		const urlThread = page.url.searchParams.get('thread')?.trim() || null;
		const urlJobs = page.url.searchParams.get('jobs');
		if (urlThread && urlThread !== lastHandledQueryThread && urlThread !== activeThreadId) {
			lastHandledQueryThread = urlThread;
			void openThread(urlThread);
		}
		if (urlJobs === '1' && canScheduleJobs && !jobsDrawerOpen) {
			jobsDrawerOpen = true;
		}
	});

	onMount(() => {
		void (async () => {
			await loadThreads();
			const urlThread = page.url.searchParams.get('thread')?.trim() || null;
			if (urlThread) {
				lastHandledQueryThread = urlThread;
				await openThread(urlThread);
				return;
			}
			const remembered = readRememberedThread();
			if (remembered && threads.some((t) => t.id === remembered)) {
				await openThread(remembered);
			}
		})();
	});
</script>

<div class={cn('flex min-h-0 flex-1 flex-col', className)} data-testid="assistant-chat">
	<!-- Minimal conversation toolbar -->
	<div
		class="mx-auto flex w-full max-w-4xl items-center justify-between gap-2 px-4 pt-2 pb-1 sm:px-6"
	>
		<div class="flex min-w-0 items-center gap-1.5">
			<Popover.Root bind:open={threadsOpen}>
				<Popover.Trigger>
					{#snippet child({ props })}
						<Button
							type="button"
							variant="ghost"
							size="sm"
							class="h-7 gap-1.5 rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground"
							data-testid="assistant-threads-trigger"
							{...props}
						>
							<HistoryIcon class="size-3.5" />
							<span>Conversations</span>
							{#if threads.length > 0}
								<span class="py-0.2 rounded-full bg-muted px-1.5 text-[10px] tabular-nums">
									{threads.length}
								</span>
							{/if}
						</Button>
					{/snippet}
				</Popover.Trigger>
				<Popover.Content align="start" class="w-80 p-2" data-testid="assistant-threads-panel">
					<div class="mb-2 flex items-center justify-between px-2 pt-1">
						<p class="text-xs font-semibold">Recent conversations</p>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							class="h-6 gap-1 px-2 text-xs"
							onclick={startNewChat}
						>
							<PlusIcon class="size-3" />
							New
						</Button>
					</div>
					{#if loadingThreads && threads.length === 0}
						<p class="px-2 py-4 text-center text-xs text-muted-foreground">Loading…</p>
					{:else if threads.length === 0}
						<p class="px-2 py-4 text-center text-xs text-muted-foreground">
							No saved conversations yet.
						</p>
					{:else}
						<ul class="m-0 max-h-72 list-none space-y-0.5 overflow-y-auto p-0">
							{#each threads as thread (thread.id)}
								<li class="group flex items-center gap-1">
									<button
										type="button"
										onclick={() => void openThread(thread.id)}
										class={cn(
											'min-w-0 flex-1 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-muted',
											activeThreadId === thread.id && 'bg-muted font-medium'
										)}
										data-testid="assistant-thread-item"
									>
										<p class="truncate">{thread.title}</p>
										<p class="mt-0.5 text-[10px] text-muted-foreground">
											{new Date(thread.last_message_at).toLocaleDateString(undefined, {
												month: 'short',
												day: 'numeric'
											})}
										</p>
									</button>
									<button
										type="button"
										aria-label="Delete conversation"
										onclick={(e) => void deleteThread(thread.id, e)}
										class="rounded-md p-1.5 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:bg-destructive/10 hover:text-destructive"
									>
										<Trash2Icon class="size-3.5" />
									</button>
								</li>
							{/each}
						</ul>
					{/if}
				</Popover.Content>
			</Popover.Root>
			{#if canScheduleJobs}
				<Button
					type="button"
					variant="ghost"
					size="sm"
					class="h-7 gap-1.5 rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground"
					data-testid="assistant-jobs-trigger"
					onclick={() => {
						jobsDrawerOpen = true;
					}}
				>
					<CalendarClockIcon class="size-3.5" />
					<span>Scheduled</span>
					{#if activeJobsCount > 0}
						<span class="py-0.2 rounded-full bg-muted px-1.5 text-[10px] tabular-nums">
							{activeJobsCount}
						</span>
					{/if}
				</Button>
			{/if}
			{#if activeThreadTitle}
				<span class="hidden truncate text-xs text-muted-foreground sm:inline">
					· {activeThreadTitle}
				</span>
			{/if}
		</div>

		{#if !isEmpty}
			<Button
				type="button"
				variant="ghost"
				size="sm"
				class="h-7 gap-1 rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground"
				onclick={startNewChat}
				data-testid="assistant-new-chat"
			>
				<PlusIcon class="size-3.5" />
				<span>New chat</span>
			</Button>
		{/if}
	</div>

	<!-- Message stream / Empty state -->
	<div bind:this={scrollContainer} class="min-h-0 flex-1 overflow-y-auto px-4 sm:px-6">
		<div class="mx-auto flex w-full max-w-4xl flex-col py-4">
			{#if openingThread}
				<div class="my-auto flex items-center justify-center py-12 text-xs text-muted-foreground">
					Loading conversation…
				</div>
			{:else if isEmpty}
				<div class="my-auto flex flex-col items-center justify-center py-8 text-center sm:py-12">
					<div
						class="mb-4 flex size-11 items-center justify-center rounded-2xl bg-foreground text-background shadow-sm"
					>
						<SparklesIcon class="size-5" />
					</div>
					<h1 class="text-xl font-semibold tracking-tight sm:text-2xl">
						{role === 'billing'
							? `Accounting assistant for ${orgName}`
							: `What can I handle for ${orgName}?`}
					</h1>
					<p class="mt-1.5 max-w-lg text-sm text-muted-foreground">
						{#if role === 'billing'}
							Ask for financial reports, VAT/tax breakdowns, invoice &amp; bill reconciliations,
							receipt checks, and cashflow charts. Your conversations are private to you.
						{:else}
							Ask for reports, charts, client summaries, or tell me to create invoices, log
							payments, manage tasks, and send follow-ups.
						{/if}
					</p>

					<div class="mt-6 flex max-w-2xl flex-wrap justify-center gap-2">
						{#each starterPrompts as starter (starter.label)}
							<button
								type="button"
								onclick={() => void sendPrompt(starter.prompt)}
								class="rounded-full border border-border/80 bg-card px-3.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:border-foreground/30 hover:bg-muted/70"
							>
								{starter.label}
							</button>
						{/each}
					</div>
				</div>
			{:else}
				<div class="space-y-6 pb-6">
					{#each chat.messages as message, idx (message.id)}
						<AssistantMessage
							{message}
							isStreaming={isBusy &&
								idx === chat.messages.length - 1 &&
								message.role === 'assistant'}
							isChatBusy={isBusy}
							hasFailedApproval={hasFailedApprovalSubmission && idx === chat.messages.length - 1}
							{actionHandlers}
							onNavigate={handleNavigate}
							onApproveTool={handleApproveTool}
							onDenyTool={handleDenyTool}
							onApproveAllTools={(ids) => void handleApproveAllTools(ids)}
							onDenyAllTools={(ids) => void handleDenyAllTools(ids)}
						/>
					{/each}

					{#if chat.status === 'submitted'}
						<div class="flex items-center gap-3 text-xs text-muted-foreground">
							<div
								class="flex size-7 items-center justify-center rounded-full bg-muted ring-1 ring-foreground/10"
							>
								<SparklesIcon class="size-3.5 animate-pulse" />
							</div>
							<span>Thinking…</span>
						</div>
					{/if}
				</div>
			{/if}

			{#if providerNotConfigured}
				<div
					class="my-3 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/8 px-4 py-3 text-sm"
					data-testid="assistant-provider-setup-banner"
				>
					<div class="flex items-start gap-2.5">
						<WrenchIcon class="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300" />
						<div>
							<p class="font-medium">Connect an AI provider to start chatting</p>
							<p class="text-xs text-muted-foreground">
								{#if role === 'owner'}
									Add an OpenAI, Anthropic, Google, or OpenRouter key under Organisation →
									Integrations.
								{:else}
									Ask an organisation Owner to connect an AI provider under Organisation →
									Integrations.
								{/if}
							</p>
						</div>
					</div>
					{#if role === 'owner'}
						<Button size="sm" href="/org/integrations" class="rounded-full">
							Open Integrations
						</Button>
					{/if}
				</div>
			{:else if chatErrorMessage || chat.error}
				<div
					class="my-3 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-destructive/30 bg-destructive/8 px-4 py-3 text-xs text-destructive"
					role="alert"
				>
					<span class="min-w-0 flex-1">
						{chatErrorMessage ?? extractErrorInfo(chat.error).message}
					</span>
					{#if hasFailedApprovalSubmission}
						<Button
							type="button"
							size="sm"
							variant="outline"
							onclick={retryPendingApprovals}
							class="h-7 shrink-0 gap-1.5 rounded-full border-destructive/40 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
							data-testid="assistant-retry-approvals"
						>
							<RotateCwIcon class="size-3" />
							Retry actions
						</Button>
					{/if}
				</div>
			{:else if hasFailedApprovalSubmission}
				<div
					class="my-3 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/8 px-4 py-3 text-xs"
					role="status"
				>
					<span class="min-w-0 flex-1 text-foreground">
						Your approved actions did not finish running. Retry them or send a follow-up message to
						continue.
					</span>
					<Button
						type="button"
						size="sm"
						onclick={retryPendingApprovals}
						class="h-7 shrink-0 gap-1.5 rounded-full text-xs"
						data-testid="assistant-retry-approvals"
					>
						<RotateCwIcon class="size-3" />
						Retry actions
					</Button>
				</div>
			{/if}
		</div>
	</div>

	<!-- Centered floating composer -->
	<div
		class="shrink-0 bg-gradient-to-t from-background via-background to-transparent px-4 pt-2 pb-4 sm:px-6"
	>
		<form
			onsubmit={handleFormSubmit}
			class="mx-auto flex w-full max-w-4xl items-end gap-2 rounded-3xl border border-border/90 bg-card px-3 py-2 shadow-sm ring-1 ring-foreground/5 focus-within:border-foreground/30 focus-within:ring-foreground/15"
		>
			<textarea
				bind:this={textareaEl}
				bind:value={input}
				oninput={resizeTextarea}
				onkeydown={handleKeydown}
				rows={1}
				placeholder="Ask anything or tell Headquarters what to do…"
				aria-label="Message AI business assistant"
				class="max-h-44 min-h-[38px] flex-1 resize-none border-0 bg-transparent px-2 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:ring-0 focus:outline-none"
				data-testid="assistant-composer-input"></textarea>

			{#if isBusy}
				<Button
					type="button"
					size="icon"
					variant="outline"
					onclick={() => void chat.stop()}
					aria-label="Stop generating"
					class="size-9 shrink-0 rounded-full"
					data-testid="assistant-stop-button"
				>
					<SquareIcon class="size-3.5 fill-current" />
				</Button>
			{:else}
				<Button
					type="submit"
					size="icon"
					disabled={!input.trim()}
					aria-label="Send message"
					class="size-9 shrink-0 rounded-full"
					data-testid="assistant-send-button"
				>
					<ArrowUpIcon class="size-4" />
				</Button>
			{/if}
		</form>
		<p class="mx-auto mt-1.5 max-w-4xl text-center text-[11px] text-muted-foreground">
			{#if role === 'billing'}
				Read-only financial access · Conversations are strictly private to you
			{:else}
				Connected to Headquarters MCP · Sensitive actions always ask for approval first
			{/if}
		</p>
	</div>
</div>

{#if canScheduleJobs}
	<AssistantJobsDrawer
		bind:this={jobsDrawerRef}
		bind:open={jobsDrawerOpen}
		onActiveCountChange={(count) => {
			activeJobsCount = count;
		}}
		{api}
		{orgId}
		{timezone}
		{role}
		onOpenThread={(threadId) => {
			void loadThreads();
			void openThread(threadId);
		}}
	/>
{/if}
