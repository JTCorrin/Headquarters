<script lang="ts">
	import type { BaseComponentProps } from '@json-render/svelte';
	import StatusBadge from '$lib/components/crm/status-badge.svelte';

	let {
		props,
		children
	}: BaseComponentProps<{
		title?: string;
		subtitle?: string;
		badge?: string;
	}> = $props();
</script>

<section class="rounded-2xl bg-card p-4 ring-1 ring-foreground/8 dark:ring-foreground/12">
	{#if props.title || props.subtitle || props.badge}
		<div class="mb-3 flex items-start justify-between gap-3">
			<div class="min-w-0">
				{#if props.title}
					<h3 class="text-sm font-semibold tracking-tight">{props.title}</h3>
				{/if}
				{#if props.subtitle}
					<p class="mt-0.5 text-xs text-muted-foreground">{props.subtitle}</p>
				{/if}
			</div>
			{#if props.badge}
				<StatusBadge status={props.badge} />
			{/if}
		</div>
	{/if}
	{@render children?.()}
</section>
