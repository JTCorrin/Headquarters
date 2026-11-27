<script lang="ts">
	import type { BaseComponentProps } from '@json-render/svelte';
	import { cn } from '$lib/utils.js';

	let {
		props,
		children
	}: BaseComponentProps<{
		direction?: 'vertical' | 'horizontal';
		gap?: 'sm' | 'md' | 'lg';
	}> = $props();

	const gapClass = $derived(
		props.gap === 'sm' ? 'gap-2' : props.gap === 'lg' ? 'gap-5' : 'gap-3.5'
	);
	const dirClass = $derived(
		props.direction === 'horizontal' ? 'flex-row flex-wrap items-stretch' : 'flex-col'
	);
</script>

<div class={cn('flex min-w-0', dirClass, gapClass)}>
	{@render children?.()}
</div>
