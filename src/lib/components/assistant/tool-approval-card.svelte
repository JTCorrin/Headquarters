<script lang="ts">
	import { Button } from '$lib/components/ui/button/index.js';
	import { approvalReasonForTool, labelForTool } from '$lib/assistant/policy.js';
	import ShieldAlertIcon from '@lucide/svelte/icons/shield-alert';
	import CheckIcon from '@lucide/svelte/icons/check';
	import XIcon from '@lucide/svelte/icons/x';

	let {
		toolName,
		input,
		reason,
		busy = false,
		onApprove,
		onDeny
	}: {
		toolName: string;
		input: unknown;
		reason?: string;
		busy?: boolean;
		onApprove: () => void;
		onDeny: () => void;
	} = $props();

	const title = $derived(labelForTool(toolName));
	const invoiceNumber = $derived(
		toolName === 'send_agent_email'
			? (input as { invoice_pdf?: { number?: string } } | undefined)?.invoice_pdf?.number
			: undefined
	);
	const description = $derived(
		invoiceNumber
			? `Emails a PDF copy of invoice ${invoiceNumber} from Agent Email. Its status stays unchanged.`
			: reason || approvalReasonForTool(toolName)
	);

	const previewEntries = $derived.by(() => {
		if (!input || typeof input !== 'object' || Array.isArray(input)) return [];
		return Object.entries(input as Record<string, unknown>)
			.filter(([, val]) => val !== undefined && val !== null && val !== '')
			.slice(0, 6)
			.map(([key, val]) => ({
				key: key.replace(/_/g, ' '),
				value:
					key === 'invoice_pdf' && invoiceNumber
						? invoiceNumber
						: typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean'
							? String(val)
							: JSON.stringify(val)
			}));
	});
</script>

<div
	class="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4 dark:border-amber-400/25 dark:bg-amber-400/8"
	data-testid="tool-approval-card"
>
	<div class="flex items-start gap-3">
		<div
			class="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-700 dark:text-amber-300"
		>
			<ShieldAlertIcon class="size-4" />
		</div>
		<div class="min-w-0 flex-1">
			<p class="text-sm font-semibold tracking-tight">Approve action: {title}</p>
			<p class="mt-0.5 text-xs text-muted-foreground">{description}</p>

			{#if previewEntries.length > 0}
				<dl
					class="mt-3 grid grid-cols-1 gap-x-4 gap-y-1.5 rounded-xl bg-background/70 p-3 text-xs sm:grid-cols-2"
				>
					{#each previewEntries as entry (entry.key)}
						<div class="min-w-0">
							<dt class="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
								{entry.key}
							</dt>
							<dd class="mt-0.5 truncate font-mono text-xs text-foreground">{entry.value}</dd>
						</div>
					{/each}
				</dl>
			{/if}

			<div class="mt-3 flex flex-wrap items-center gap-2">
				<Button
					type="button"
					size="sm"
					disabled={busy}
					onclick={onApprove}
					class="h-8 rounded-full px-4 text-xs"
					data-testid="tool-approval-approve"
				>
					<CheckIcon class="mr-1.5 size-3.5" />
					Approve &amp; run
				</Button>
				<Button
					type="button"
					size="sm"
					variant="outline"
					disabled={busy}
					onclick={onDeny}
					class="h-8 rounded-full px-4 text-xs"
					data-testid="tool-approval-deny"
				>
					<XIcon class="mr-1.5 size-3.5" />
					Deny
				</Button>
			</div>
		</div>
	</div>
</div>
