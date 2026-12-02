<script lang="ts">
	import { SPEC_DATA_PART_TYPE, type ActionHandler } from '@json-render/core';
	import { buildSpecFromParts, JsonUIProvider, Renderer, type DataPart } from '@json-render/svelte';
	import { getToolOrDynamicToolName, isToolUIPart, type UIMessage } from 'ai';
	import { Button } from '$lib/components/ui/button/index.js';
	import CheckIcon from '@lucide/svelte/icons/check';
	import SparklesIcon from '@lucide/svelte/icons/sparkles';
	import XIcon from '@lucide/svelte/icons/x';
	import MarkdownBlock from './markdown-block.svelte';
	import ToolActivityPill from './tool-activity-pill.svelte';
	import ToolApprovalCard from './tool-approval-card.svelte';
	import { assistantUiRegistry } from './ui/registry.js';

	let {
		message,
		isStreaming = false,
		isChatBusy = false,
		hasFailedApproval = false,
		actionHandlers,
		onNavigate,
		onApproveTool,
		onDenyTool,
		onApproveAllTools,
		onDenyAllTools
	}: {
		message: UIMessage;
		isStreaming?: boolean;
		isChatBusy?: boolean;
		hasFailedApproval?: boolean;
		actionHandlers: Record<string, ActionHandler>;
		onNavigate: (href: string) => void;
		onApproveTool: (approvalId: string) => void;
		onDenyTool: (approvalId: string) => void;
		onApproveAllTools?: (approvalIds: string[]) => void;
		onDenyAllTools?: (approvalIds: string[]) => void;
	} = $props();

	const spec = $derived(buildSpecFromParts((message.parts ?? []) as unknown as DataPart[]));

	const firstSpecIndex = $derived(
		(message.parts ?? []).findIndex((part) => part.type === SPEC_DATA_PART_TYPE)
	);

	const userText = $derived(
		(message.parts ?? [])
			.filter((p): p is { type: 'text'; text: string } => p.type === 'text')
			.map((p) => p.text)
			.join('\n')
			.trim()
	);

	const hasVisibleContent = $derived(
		(message.parts ?? []).some(
			(part) =>
				(part.type === 'text' && part.text.trim().length > 0) ||
				part.type === SPEC_DATA_PART_TYPE ||
				isToolUIPart(part)
		)
	);

	function approvalInfo(part: unknown): { id: string; reason?: string } | null {
		if (!part || typeof part !== 'object') return null;
		const rec = part as Record<string, unknown>;
		if (rec.state !== 'approval-requested') return null;
		const approval = rec.approval as Record<string, unknown> | undefined;
		if (!approval || typeof approval.id !== 'string') return null;
		const requestReason =
			typeof approval.requestReason === 'string' && approval.requestReason.trim()
				? approval.requestReason
				: typeof approval.reason === 'string' && approval.reason.trim()
					? approval.reason
					: undefined;
		return {
			id: approval.id,
			reason: requestReason
		};
	}

	function approvalDecision(part: unknown): boolean | undefined {
		if (!part || typeof part !== 'object') return undefined;
		const approval = (part as Record<string, unknown>).approval as
			Record<string, unknown> | undefined;
		return typeof approval?.approved === 'boolean' ? approval.approved : undefined;
	}

	const pendingApprovalIds = $derived(
		(message.parts ?? [])
			.map((part) => (isToolUIPart(part) ? approvalInfo(part)?.id : null))
			.filter((id): id is string => typeof id === 'string')
	);

	const firstPendingApprovalIndex = $derived(
		(message.parts ?? []).findIndex((part) => isToolUIPart(part) && approvalInfo(part) !== null)
	);

	function approveAllPending() {
		const ids = [...pendingApprovalIds];
		if (ids.length === 0) return;
		if (onApproveAllTools) {
			onApproveAllTools(ids);
		} else {
			for (const id of ids) onApproveTool(id);
		}
	}

	function denyAllPending() {
		const ids = [...pendingApprovalIds];
		if (ids.length === 0) return;
		if (onDenyAllTools) {
			onDenyAllTools(ids);
		} else {
			for (const id of ids) onDenyTool(id);
		}
	}
</script>

{#if message.role === 'user'}
	<div class="flex justify-end" data-testid="assistant-user-message">
		<div
			class="max-w-[85%] rounded-2xl rounded-br-md bg-foreground px-4 py-2.5 text-sm text-background sm:max-w-[75%]"
		>
			<p class="whitespace-pre-wrap">{userText}</p>
		</div>
	</div>
{:else}
	<div class="flex items-start gap-3" data-testid="assistant-reply-message">
		<div
			class="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-foreground ring-1 ring-foreground/10"
		>
			<SparklesIcon class="size-3.5" />
		</div>
		<div class="min-w-0 flex-1 space-y-3">
			{#each message.parts ?? [] as part, idx (idx)}
				{#if part.type === 'text'}
					{#if part.text.trim()}
						<MarkdownBlock content={part.text} />
					{/if}
				{:else if part.type === SPEC_DATA_PART_TYPE}
					{#if idx === firstSpecIndex && spec}
						<div data-testid="assistant-genui-block">
							<JsonUIProvider
								initialState={spec.state ?? {}}
								handlers={actionHandlers}
								navigate={onNavigate}
							>
								<Renderer {spec} registry={assistantUiRegistry} loading={isStreaming} />
							</JsonUIProvider>
						</div>
					{/if}
				{:else if isToolUIPart(part)}
					{@const tName = getToolOrDynamicToolName(part)}
					{@const pendingApproval = approvalInfo(part)}
					{#if pendingApproval}
						{#if pendingApprovalIds.length >= 2 && idx === firstPendingApprovalIndex}
							<div
								class="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs dark:border-amber-400/25 dark:bg-amber-400/10"
								data-testid="tool-approval-batch-bar"
							>
								<span class="font-medium text-foreground">
									{pendingApprovalIds.length} actions require your approval
								</span>
								<div class="flex items-center gap-1.5">
									<Button
										type="button"
										size="sm"
										disabled={isStreaming || isChatBusy}
										onclick={approveAllPending}
										class="h-7 rounded-full px-3 text-xs"
										data-testid="tool-approval-approve-all"
									>
										<CheckIcon class="mr-1 size-3" />
										Approve all
									</Button>
									<Button
										type="button"
										size="sm"
										variant="outline"
										disabled={isStreaming || isChatBusy}
										onclick={denyAllPending}
										class="h-7 rounded-full px-3 text-xs"
										data-testid="tool-approval-deny-all"
									>
										<XIcon class="mr-1 size-3" />
										Deny all
									</Button>
								</div>
							</div>
						{/if}
						<ToolApprovalCard
							toolName={tName}
							input={'input' in part ? part.input : undefined}
							reason={pendingApproval.reason}
							busy={isStreaming || isChatBusy}
							onApprove={() => onApproveTool(pendingApproval.id)}
							onDeny={() => onDenyTool(pendingApproval.id)}
						/>
					{:else}
						<div class="flex flex-wrap gap-1.5">
							<ToolActivityPill
								toolName={tName}
								state={'state' in part ? String(part.state) : 'output-available'}
								input={'input' in part ? part.input : undefined}
								output={'output' in part ? part.output : undefined}
								errorText={'errorText' in part && typeof part.errorText === 'string'
									? part.errorText
									: undefined}
								approved={approvalDecision(part)}
								isChatBusy={isChatBusy || isStreaming}
								isWaitingForMoreApprovals={pendingApprovalIds.length > 0}
								isFailedApproval={hasFailedApproval}
							/>
						</div>
					{/if}
				{/if}
			{/each}
			{#if !hasVisibleContent && isStreaming}
				<p class="py-1 text-xs text-muted-foreground">Working…</p>
			{/if}
		</div>
	</div>
{/if}
