<script lang="ts">
	import type { AppNavGroup } from './app-nav.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Popover from '$lib/components/ui/popover/index.js';
	import LayoutGridIcon from '@lucide/svelte/icons/layout-grid';
	import PanelLeftIcon from '@lucide/svelte/icons/panel-left';
	import { cn } from '$lib/utils.js';

	let {
		groups,
		showSidebar = $bindable(false)
	}: {
		groups: AppNavGroup[];
		showSidebar?: boolean;
	} = $props();

	let open = $state(false);
</script>

<Popover.Root bind:open>
	<Popover.Trigger>
		{#snippet child({ props })}
			<Button
				type="button"
				variant="ghost"
				size="sm"
				class="h-8 gap-1.5 rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground"
				data-testid="workspace-pages-toggle"
				{...props}
			>
				<LayoutGridIcon class="size-3.5" />
				<span class="hidden sm:inline">Pages</span>
			</Button>
		{/snippet}
	</Popover.Trigger>

	<Popover.Content align="end" class="w-[min(92vw,34rem)] p-4">
		<div class="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-3">
			{#each groups as group, gi (group.label ?? gi)}
				<div class="min-w-0">
					<p
						class="mb-1.5 px-2 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase"
					>
						{group.label ?? 'Core'}
					</p>
					<ul class="m-0 list-none space-y-0.5 p-0">
						{#each group.items as item (item.href + item.label)}
							<li>
								<a
									href={item.href}
									onclick={() => (open = false)}
									class={cn(
										'block truncate rounded-lg px-2 py-1 text-xs transition-colors hover:bg-muted',
										item.active ? 'bg-muted font-medium text-foreground' : 'text-foreground/85'
									)}
								>
									{item.label}
								</a>
							</li>
						{/each}
					</ul>
				</div>
			{/each}
		</div>

		<div class="mt-4 flex items-center justify-between border-t pt-3">
			<span class="text-[11px] text-muted-foreground">Prefer the full left navigation?</span>
			<Button
				type="button"
				variant={showSidebar ? 'secondary' : 'outline'}
				size="sm"
				class="h-7 gap-1.5 rounded-full px-3 text-xs"
				onclick={() => {
					showSidebar = !showSidebar;
					open = false;
				}}
				data-testid="toggle-classic-sidebar"
			>
				<PanelLeftIcon class="size-3" />
				{showSidebar ? 'Hide sidebar' : 'Show sidebar'}
			</Button>
		</div>
	</Popover.Content>
</Popover.Root>
