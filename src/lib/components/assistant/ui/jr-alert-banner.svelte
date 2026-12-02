<script lang="ts">
	import type { BaseComponentProps } from '@json-render/svelte';
	import { cn } from '$lib/utils.js';
	import AlertTriangleIcon from '@lucide/svelte/icons/triangle-alert';
	import CheckCircle2Icon from '@lucide/svelte/icons/circle-check';
	import InfoIcon from '@lucide/svelte/icons/info';

	let {
		props
	}: BaseComponentProps<{
		title: string;
		message: string;
		tone?: 'default' | 'positive' | 'warning' | 'destructive' | 'info';
	}> = $props();

	const toneClasses = $derived.by(() => {
		switch (props.tone) {
			case 'positive':
				return 'bg-emerald-500/8 text-emerald-950 ring-emerald-500/20 dark:text-emerald-200';
			case 'warning':
				return 'bg-amber-500/8 text-amber-950 ring-amber-500/25 dark:text-amber-200';
			case 'destructive':
				return 'bg-destructive/10 text-destructive ring-destructive/25';
			case 'info':
				return 'bg-sky-500/8 text-sky-950 ring-sky-500/20 dark:text-sky-200';
			default:
				return 'bg-muted/60 text-foreground ring-foreground/10';
		}
	});
</script>

<div class={cn('flex items-start gap-3 rounded-2xl px-4 py-3 ring-1', toneClasses)}>
	{#if props.tone === 'positive'}
		<CheckCircle2Icon class="mt-0.5 size-4 shrink-0" />
	{:else if props.tone === 'warning' || props.tone === 'destructive'}
		<AlertTriangleIcon class="mt-0.5 size-4 shrink-0" />
	{:else}
		<InfoIcon class="mt-0.5 size-4 shrink-0" />
	{/if}
	<div class="min-w-0">
		<p class="text-sm font-semibold">{props.title}</p>
		<p class="mt-0.5 text-xs opacity-90">{props.message}</p>
	</div>
</div>
