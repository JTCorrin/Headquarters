<script lang="ts">
	import { SPEC_DATA_PART_TYPE, type ActionHandler } from '@json-render/core';
	import { buildSpecFromParts, JsonUIProvider, Renderer, type DataPart } from '@json-render/svelte';
	import { getToolOrDynamicToolName, isToolUIPart, type UIMessage } from 'ai';
	import SparklesIcon from '@lucide/svelte/icons/sparkles';
	import MarkdownBlock from './markdown-block.svelte';
	import ToolActivityPill from './tool-activity-pill.svelte';
	import ToolApprovalCard from './tool-approval-card.svelte';
	import { assistantUiRegistry } from './ui/registry.js';

	let {
		message,
		isStreaming = false,
		actionHandlers,
		onNavigate,
		onApproveTool,
		onDenyTool
	}: {
		message: UIMessage;
		isStreaming?: boolean;
		actionHandlers: Record<string, ActionHandler>;
		onNavigate: (href: string) => void;
		onApproveTool: (approvalId: string) => void;
		onDenyTool: (approvalId: string) => void;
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
		return {
			id: approval.id,
			reason: typeof approval.reason === 'string' ? approval.reason : undefined
		};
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
						<ToolApprovalCard
							toolName={tName}
							input={'input' in part ? part.input : undefined}
							reason={pendingApproval.reason}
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
