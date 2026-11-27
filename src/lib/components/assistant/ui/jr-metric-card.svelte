<script lang="ts">
	import type { BaseComponentProps } from '@json-render/svelte';
	import { cn } from '$lib/utils.js';

	let {
		props
	}: BaseComponentProps<{
		label: string;
		value: string;
		hint?: string;
		tone?: 'default' | 'positive' | 'warning' | 'destructive' | 'info';
	}> = $props();

	const valueToneClass = $derived.by(() => {
		switch (props.tone) {
			case 'positive':
				return 'text-emerald-600 dark:text-emerald-400';
			case 'warning':
				return 'text-amber-600 dark:text-amber-400';
			case 'destructive':
				return 'text-destructive';
			case 'info':
				return 'text-sky-600 dark:text-sky-400';
			default:
				return 'text-foreground';
		}
	});
</script>

<div class="rounded-2xl bg-card p-4 ring-1 ring-foreground/8 dark:ring-foreground/12">
	<p class="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
		{props.label}
	</p>
	<p class={cn('mt-1.5 text-xl font-semibold tracking-tight tabular-nums', valueToneClass)}>
		{props.value}
	</p>
	{#if props.hint}
		<p class="mt-1 truncate text-xs text-muted-foreground">{props.hint}</p>
	{/if}
</div>
