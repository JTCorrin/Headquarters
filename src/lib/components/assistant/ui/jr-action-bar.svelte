<script lang="ts">
	import { getActionContext, type BaseComponentProps } from '@json-render/svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import SparklesIcon from '@lucide/svelte/icons/sparkles';
	import ArrowUpRightIcon from '@lucide/svelte/icons/arrow-up-right';
	import { isSafeAppHref, isSafeExternalHref } from './format.js';

	interface ActionItem {
		label: string;
		variant?: 'default' | 'outline' | 'secondary' | 'ghost';
		action: 'ask_ai' | 'navigate' | 'open_url';
		prompt?: string;
		href?: string;
	}

	let {
		props
	}: BaseComponentProps<{
		actions: ActionItem[];
	}> = $props();

	const actionCtx = getActionContext();

	function handleClick(item: ActionItem) {
		if (item.action === 'ask_ai' && item.prompt) {
			void actionCtx.execute({ action: 'ask_ai', params: { prompt: item.prompt } });
		} else if (item.action === 'navigate' && isSafeAppHref(item.href)) {
			void actionCtx.execute({ action: 'navigate', params: { href: item.href } });
		} else if (item.action === 'open_url' && isSafeExternalHref(item.href)) {
			void actionCtx.execute({ action: 'open_url', params: { href: item.href } });
		}
	}
</script>

{#if props.actions && props.actions.length > 0}
	<div class="flex flex-wrap gap-2">
		{#each props.actions as item, idx (item.label + idx)}
			<Button
				type="button"
				size="sm"
				variant={item.variant ?? 'outline'}
				class="h-8 rounded-full px-3.5 text-xs"
				onclick={() => handleClick(item)}
			>
				{#if item.action === 'ask_ai'}
					<SparklesIcon class="mr-1.5 size-3.5" />
				{/if}
				<span>{item.label}</span>
				{#if item.action === 'navigate' || item.action === 'open_url'}
					<ArrowUpRightIcon class="ml-1 size-3 opacity-70" />
				{/if}
			</Button>
		{/each}
	</div>
{/if}
