<script lang="ts">
	import type { BaseComponentProps } from '@json-render/svelte';
	import { cn } from '$lib/utils.js';

	let {
		props,
		children
	}: BaseComponentProps<{
		columns?: 1 | 2 | 3 | 4;
		gap?: 'sm' | 'md' | 'lg';
	}> = $props();

	const colsClass = $derived.by(() => {
		switch (props.columns) {
			case 1:
				return 'grid-cols-1';
			case 2:
				return 'grid-cols-1 sm:grid-cols-2';
			case 4:
				return 'grid-cols-2 lg:grid-cols-4';
			case 3:
			default:
				return 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3';
		}
	});

	const gapClass = $derived(props.gap === 'sm' ? 'gap-2' : props.gap === 'lg' ? 'gap-4' : 'gap-3');
</script>

<div class={cn('grid min-w-0', colsClass, gapClass)}>
	{@render children?.()}
</div>
