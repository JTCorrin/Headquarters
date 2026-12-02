<script lang="ts">
	import {
		extractMcpToolErrorMessage,
		isMcpToolError,
		labelForTool
	} from '$lib/assistant/policy.js';
	import CheckIcon from '@lucide/svelte/icons/check';
	import ClockIcon from '@lucide/svelte/icons/clock';
	import Loader2Icon from '@lucide/svelte/icons/loader-2';
	import XCircleIcon from '@lucide/svelte/icons/x-circle';
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
	import { cn } from '$lib/utils.js';

	let {
		toolName,
		state: partState,
		input,
		output,
		errorText,
		approved,
		isChatBusy = false,
		isWaitingForMoreApprovals = false,
		isFailedApproval = false
	}: {
		toolName: string;
		state: string;
		input?: unknown;
		output?: unknown;
		errorText?: string;
		approved?: boolean;
		isChatBusy?: boolean;
		isWaitingForMoreApprovals?: boolean;
		isFailedApproval?: boolean;
	} = $props();

	let expanded = $state(false);

	const label = $derived(labelForTool(toolName));
	const mcpErrorMessage = $derived(
		partState === 'output-available' ? extractMcpToolErrorMessage(output) : null
	);
	const isMcpFailure = $derived(partState === 'output-available' && isMcpToolError(output));
	const isDeclinedPending = $derived(partState === 'approval-responded' && approved === false);
	const isQueuedApproval = $derived(
		partState === 'approval-responded' && approved !== false && isWaitingForMoreApprovals
	);
	const isStalledApproval = $derived(
		partState === 'approval-responded' &&
			approved !== false &&
			!isWaitingForMoreApprovals &&
			(isFailedApproval || !isChatBusy)
	);
	const isRunning = $derived(
		partState === 'input-streaming' ||
			partState === 'input-available' ||
			(partState === 'approval-responded' &&
				approved !== false &&
				!isWaitingForMoreApprovals &&
				!isFailedApproval &&
				isChatBusy)
	);
	const isError = $derived(
		partState === 'output-error' ||
			partState === 'output-denied' ||
			isMcpFailure ||
			isStalledApproval
	);
	const isDone = $derived(partState === 'output-available' && !isMcpFailure);

	const displayErrorText = $derived(
		errorText ??
			mcpErrorMessage ??
			(isStalledApproval
				? 'This approved action did not run. Use “Retry actions” below to try again.'
				: undefined)
	);

	const statusText = $derived.by(() => {
		if (partState === 'output-denied') return 'Denied';
		if (isDeclinedPending) return isWaitingForMoreApprovals ? 'Declined · waiting…' : 'Declined';
		if (isQueuedApproval) return 'Approved · waiting…';
		if (isStalledApproval) return 'Not run';
		if (partState === 'output-error' || isMcpFailure) return 'Failed';
		if (isDone) return 'Done';
		return 'Running…';
	});
</script>

<div class="inline-flex max-w-full flex-col">
	<button
		type="button"
		onclick={() => (expanded = !expanded)}
		class={cn(
			'inline-flex w-fit max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors',
			isError
				? 'border-destructive/30 bg-destructive/5 text-destructive'
				: 'border-border/70 bg-muted/40 text-muted-foreground hover:bg-muted/80 hover:text-foreground'
		)}
		data-testid="tool-activity-pill"
		data-tool-status={isError ? 'error' : isDone ? 'done' : isRunning ? 'running' : 'pending'}
	>
		{#if isRunning}
			<Loader2Icon class="size-3 shrink-0 animate-spin" />
		{:else if isError}
			<XCircleIcon class="size-3 shrink-0" />
		{:else if isDeclinedPending}
			<XCircleIcon class="size-3 shrink-0 opacity-70" />
		{:else if isQueuedApproval}
			<ClockIcon class="size-3 shrink-0 opacity-70" />
		{:else}
			<CheckIcon class="size-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
		{/if}
		<span class="truncate font-medium">{label}</span>
		<span class="text-[10px] opacity-70">{statusText}</span>
		<ChevronDownIcon
			class={cn('size-3 shrink-0 opacity-60 transition-transform', expanded && 'rotate-180')}
		/>
	</button>

	{#if expanded}
		<div class="mt-1.5 max-w-xl space-y-2 rounded-xl border bg-muted/30 p-3 font-mono text-[11px]">
			{#if input !== undefined}
				<div>
					<p
						class="mb-1 font-sans text-[10px] font-medium tracking-wide text-muted-foreground uppercase"
					>
						Input
					</p>
					<pre class="max-h-36 overflow-auto whitespace-pre-wrap">{JSON.stringify(
							input,
							null,
							2
						)}</pre>
				</div>
			{/if}
			{#if displayErrorText}
				<p class="font-sans text-xs text-destructive" data-testid="tool-activity-error">
					{displayErrorText}
				</p>
			{/if}
			{#if output !== undefined && (!displayErrorText || isMcpFailure)}
				<div>
					<p
						class="mb-1 font-sans text-[10px] font-medium tracking-wide text-muted-foreground uppercase"
					>
						Output
					</p>
					<pre class="max-h-44 overflow-auto whitespace-pre-wrap">{typeof output === 'string'
							? output.slice(0, 1200)
							: JSON.stringify(output, null, 2).slice(0, 1200)}</pre>
				</div>
			{/if}
		</div>
	{/if}
</div>
