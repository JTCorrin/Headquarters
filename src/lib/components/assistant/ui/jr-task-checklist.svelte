<script lang="ts">
	import { getActionContext, type BaseComponentProps } from '@json-render/svelte';
	import { cn } from '$lib/utils.js';
	import CheckIcon from '@lucide/svelte/icons/check';

	interface ChecklistItem {
		id: string;
		version?: number;
		title: string;
		done: boolean;
		dueLabel?: string;
		priority?: string;
		relatedTo?: string;
	}

	let {
		props
	}: BaseComponentProps<{
		title?: string;
		items: ChecklistItem[];
	}> = $props();

	const actionCtx = getActionContext();
	let overrides = $state<Record<string, boolean>>({});
	let pending = $state<Record<string, boolean>>({});

	function isDone(item: ChecklistItem): boolean {
		return item.id in overrides ? overrides[item.id] : item.done;
	}

	async function toggle(item: ChecklistItem) {
		if (pending[item.id]) return;
		const nextDone = !isDone(item);
		overrides = { ...overrides, [item.id]: nextDone };
		pending = { ...pending, [item.id]: true };
		try {
			await actionCtx.execute({
				action: 'toggle_task',
				params: { id: item.id, version: item.version, done: nextDone }
			});
		} catch {
			overrides = { ...overrides, [item.id]: !nextDone };
		} finally {
			pending = { ...pending, [item.id]: false };
		}
	}
</script>

<section class="rounded-2xl bg-card p-4 ring-1 ring-foreground/8 dark:ring-foreground/12">
	{#if props.title}
		<h3 class="mb-3 text-sm font-semibold tracking-tight">{props.title}</h3>
	{/if}
	{#if !props.items || props.items.length === 0}
		<p class="text-sm text-muted-foreground">No tasks to show.</p>
	{:else}
		<ul class="m-0 list-none divide-y divide-border/60 p-0">
			{#each props.items as item (item.id)}
				{@const done = isDone(item)}
				<li class="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0">
					<button
						type="button"
						role="checkbox"
						aria-checked={done}
						disabled={pending[item.id]}
						onclick={() => toggle(item)}
						class={cn(
							'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border transition-colors',
							done
								? 'border-foreground bg-foreground text-background'
								: 'border-muted-foreground/40 hover:border-foreground'
						)}
					>
						{#if done}
							<CheckIcon class="size-3 stroke-[2.5]" />
						{/if}
					</button>
					<div class="min-w-0 flex-1">
						<p class={cn('text-sm font-medium', done && 'text-muted-foreground line-through')}>
							{item.title}
						</p>
						{#if item.dueLabel || item.relatedTo || item.priority}
							<p class="mt-0.5 text-xs text-muted-foreground">
								{[item.priority?.toUpperCase(), item.relatedTo, item.dueLabel]
									.filter(Boolean)
									.join(' · ')}
							</p>
						{/if}
					</div>
				</li>
			{/each}
		</ul>
	{/if}
</section>
