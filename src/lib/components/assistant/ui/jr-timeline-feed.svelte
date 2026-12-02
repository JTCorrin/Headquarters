<script lang="ts">
	import type { BaseComponentProps } from '@json-render/svelte';

	interface TimelineItem {
		title: string;
		detail?: string;
		when?: string;
		kind?: string;
	}

	let {
		props
	}: BaseComponentProps<{
		title?: string;
		items: TimelineItem[];
	}> = $props();
</script>

<section class="rounded-2xl bg-card p-4 ring-1 ring-foreground/8 dark:ring-foreground/12">
	{#if props.title}
		<h3 class="mb-3 text-sm font-semibold tracking-tight">{props.title}</h3>
	{/if}
	{#if !props.items || props.items.length === 0}
		<p class="text-sm text-muted-foreground">No recent activity.</p>
	{:else}
		<ol class="m-0 list-none space-y-3 p-0">
			{#each props.items as item, idx (idx)}
				<li class="flex items-start gap-3">
					<span class="mt-1.5 size-2 shrink-0 rounded-full bg-foreground/40"></span>
					<div class="min-w-0 flex-1">
						<div class="flex flex-wrap items-baseline justify-between gap-2">
							<p class="text-sm font-medium">{item.title}</p>
							{#if item.when}
								<span class="text-[11px] text-muted-foreground tabular-nums">{item.when}</span>
							{/if}
						</div>
						{#if item.detail}
							<p class="mt-0.5 text-xs text-muted-foreground">{item.detail}</p>
						{/if}
					</div>
				</li>
			{/each}
		</ol>
	{/if}
</section>
