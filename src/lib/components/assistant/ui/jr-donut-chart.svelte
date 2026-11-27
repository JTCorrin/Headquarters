<script lang="ts">
	import type { BaseComponentProps } from '@json-render/svelte';
	import { chartColor, formatNumber } from './format.js';

	interface DonutSlice {
		label: string;
		value: number;
		display?: string;
	}

	let {
		props
	}: BaseComponentProps<{
		title: string;
		subtitle?: string;
		data: DonutSlice[];
		valuePrefix?: string;
		valueSuffix?: string;
	}> = $props();

	let hoveredIdx = $state<number | null>(null);

	const slices = $derived(
		(Array.isArray(props.data) ? props.data : []).filter((d) => Number(d.value) > 0)
	);
	const total = $derived(slices.reduce((acc, s) => acc + Number(s.value || 0), 0));

	const radius = 52;
	const circumference = 2 * Math.PI * radius;

	const segments = $derived.by(() => {
		let offset = 0;
		return slices.map((slice, index) => {
			const fraction = total > 0 ? slice.value / total : 0;
			const length = fraction * circumference;
			const seg = {
				slice,
				index,
				color: chartColor(undefined, index),
				percent: Math.round(fraction * 100),
				dasharray: `${length} ${Math.max(0, circumference - length)}`,
				dashoffset: -offset
			};
			offset += length;
			return seg;
		});
	});

	const centerDisplay = $derived.by(() => {
		if (hoveredIdx !== null && slices[hoveredIdx]) {
			const s = slices[hoveredIdx];
			return {
				label: s.label,
				value: s.display ?? formatNumber(s.value, props.valuePrefix ?? '', props.valueSuffix ?? '')
			};
		}
		return {
			label: 'Total',
			value: formatNumber(total, props.valuePrefix ?? '', props.valueSuffix ?? '')
		};
	});
</script>

<section class="rounded-2xl bg-card p-4 ring-1 ring-foreground/8 dark:ring-foreground/12">
	<div class="mb-3">
		<h3 class="text-sm font-semibold tracking-tight">{props.title}</h3>
		{#if props.subtitle}
			<p class="mt-0.5 text-xs text-muted-foreground">{props.subtitle}</p>
		{/if}
	</div>

	{#if slices.length === 0}
		<p class="py-6 text-center text-sm text-muted-foreground">No breakdown data available.</p>
	{:else}
		<div class="flex flex-col items-center gap-5 sm:flex-row">
			<div class="relative size-36 shrink-0">
				<svg viewBox="0 0 140 140" class="size-full -rotate-90" role="img">
					<title>{props.title}</title>
					<circle
						cx="70"
						cy="70"
						r={radius}
						fill="none"
						stroke="currentColor"
						stroke-opacity="0.08"
						stroke-width="18"
					/>
					{#each segments as seg (seg.slice.label + seg.index)}
						<!-- svelte-ignore a11y_no_static_element_interactions -->
						<circle
							cx="70"
							cy="70"
							r={radius}
							fill="none"
							stroke={seg.color}
							stroke-width={hoveredIdx === seg.index ? 21 : 18}
							stroke-dasharray={seg.dasharray}
							stroke-dashoffset={seg.dashoffset}
							stroke-opacity={hoveredIdx === null || hoveredIdx === seg.index ? 1 : 0.45}
							class="transition-all"
							onmouseenter={() => (hoveredIdx = seg.index)}
							onmouseleave={() => (hoveredIdx = null)}
						/>
					{/each}
				</svg>
				<div
					class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-3 text-center"
				>
					<span class="max-w-full truncate text-[10px] text-muted-foreground">
						{centerDisplay.label}
					</span>
					<span class="max-w-full truncate text-sm font-semibold tabular-nums">
						{centerDisplay.value}
					</span>
				</div>
			</div>

			<ul class="m-0 min-w-0 flex-1 list-none space-y-2 p-0">
				{#each segments as seg (seg.slice.label + seg.index)}
					<li
						class="flex items-center justify-between gap-3 rounded-lg px-2 py-1 text-xs transition-colors hover:bg-muted/60"
						onmouseenter={() => (hoveredIdx = seg.index)}
						onmouseleave={() => (hoveredIdx = null)}
					>
						<span class="inline-flex min-w-0 items-center gap-2">
							<span class="size-2.5 shrink-0 rounded-full" style={`background:${seg.color}`}></span>
							<span class="truncate font-medium">{seg.slice.label}</span>
						</span>
						<span class="shrink-0 tabular-nums">
							{seg.slice.display ??
								formatNumber(seg.slice.value, props.valuePrefix ?? '', props.valueSuffix ?? '')}
							<span class="ml-1 text-muted-foreground">({seg.percent}%)</span>
						</span>
					</li>
				{/each}
			</ul>
		</div>
	{/if}
</section>
