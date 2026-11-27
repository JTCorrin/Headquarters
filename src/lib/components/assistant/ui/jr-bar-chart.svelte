<script lang="ts">
	import type { BaseComponentProps } from '@json-render/svelte';
	import { chartColor, formatNumber } from './format.js';

	interface ChartSeries {
		key: string;
		label: string;
		colorToken?: string;
	}

	let {
		props
	}: BaseComponentProps<{
		title: string;
		subtitle?: string;
		xKey: string;
		series: ChartSeries[];
		data: Record<string, unknown>[];
		layout?: 'grouped' | 'stacked';
		valuePrefix?: string;
		valueSuffix?: string;
	}> = $props();

	let hoveredIdx = $state<number | null>(null);

	const rows = $derived(Array.isArray(props.data) ? props.data : []);
	const seriesList = $derived(Array.isArray(props.series) ? props.series : []);
	const stacked = $derived(props.layout === 'stacked');

	const width = 560;
	const height = 200;
	const padLeft = 48;
	const padRight = 12;
	const padTop = 14;
	const padBottom = 28;
	const plotW = width - padLeft - padRight;
	const plotH = height - padTop - padBottom;

	function num(row: Record<string, unknown>, key: string): number {
		const v = Number(row[key] ?? 0);
		return Number.isFinite(v) ? Math.max(0, v) : 0;
	}

	const maxVal = $derived.by(() => {
		let max = 1;
		for (const row of rows) {
			if (stacked) {
				const total = seriesList.reduce((acc, s) => acc + num(row, s.key), 0);
				if (total > max) max = total;
			} else {
				for (const s of seriesList) {
					const v = num(row, s.key);
					if (v > max) max = v;
				}
			}
		}
		return max;
	});

	const ticks = $derived([0, 0.25, 0.5, 0.75, 1].map((t) => maxVal * t));
	const slotW = $derived(rows.length > 0 ? plotW / rows.length : plotW);
	const groupPad = $derived(Math.min(18, slotW * 0.22));
	const groupW = $derived(Math.max(8, slotW - groupPad));

	function yPos(val: number): number {
		return padTop + plotH - (val / maxVal) * plotH;
	}

	function barH(val: number): number {
		return Math.max(0, (val / maxVal) * plotH);
	}
</script>

<section class="rounded-2xl bg-card p-4 ring-1 ring-foreground/8 dark:ring-foreground/12">
	<div class="mb-3 flex flex-wrap items-start justify-between gap-2">
		<div class="min-w-0">
			<h3 class="text-sm font-semibold tracking-tight">{props.title}</h3>
			{#if props.subtitle}
				<p class="mt-0.5 text-xs text-muted-foreground">{props.subtitle}</p>
			{/if}
		</div>
		{#if seriesList.length > 1}
			<div class="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
				{#each seriesList as s, si (s.key)}
					<span class="inline-flex items-center gap-1.5">
						<span
							class="inline-block size-2 rounded-full"
							style={`background:${chartColor(s.colorToken, si)}`}
						></span>
						{s.label}
					</span>
				{/each}
			</div>
		{/if}
	</div>

	{#if rows.length === 0 || seriesList.length === 0}
		<p class="py-6 text-center text-sm text-muted-foreground">No chart data available.</p>
	{:else}
		<div class="relative">
			<svg viewBox={`0 0 ${width} ${height}`} class="h-52 w-full overflow-visible" role="img">
				<title>{props.title}</title>
				{#each ticks as tick, ti (ti)}
					{@const y = yPos(tick)}
					<line
						x1={padLeft}
						x2={width - padRight}
						y1={y}
						y2={y}
						stroke="currentColor"
						stroke-opacity="0.08"
						stroke-width="1"
					/>
					<text
						x={padLeft - 8}
						y={y + 3}
						text-anchor="end"
						class="fill-muted-foreground text-[10px] tabular-nums"
					>
						{formatNumber(tick, props.valuePrefix ?? '', props.valueSuffix ?? '')}
					</text>
				{/each}

				{#each rows as row, ri (ri)}
					{@const xStart = padLeft + ri * slotW + groupPad / 2}
					{@const isHovered = hoveredIdx === ri}
					<!-- svelte-ignore a11y_no_static_element_interactions -->
					<g onmouseenter={() => (hoveredIdx = ri)} onmouseleave={() => (hoveredIdx = null)}>
						<rect
							x={padLeft + ri * slotW}
							y={padTop}
							width={slotW}
							height={plotH}
							fill="currentColor"
							fill-opacity={isHovered ? '0.04' : '0'}
							rx="6"
						/>

						{#if stacked}
							{@const cumulative = seriesList.reduce<number[]>((acc, s, idx) => {
								const prev = idx === 0 ? 0 : acc[idx - 1];
								acc.push(prev + num(row, s.key));
								return acc;
							}, [])}
							{#each seriesList as s, si (s.key)}
								{@const val = num(row, s.key)}
								{@const topVal = cumulative[si]}
								<rect
									x={xStart}
									y={yPos(topVal)}
									width={groupW}
									height={barH(val)}
									rx={si === seriesList.length - 1 ? 4 : 0}
									fill={chartColor(s.colorToken, si)}
									fill-opacity={hoveredIdx === null || isHovered ? 0.92 : 0.45}
								/>
							{/each}
						{:else}
							{@const singleW = Math.max(
								4,
								(groupW - (seriesList.length - 1) * 3) / seriesList.length
							)}
							{#each seriesList as s, si (s.key)}
								{@const val = num(row, s.key)}
								<rect
									x={xStart + si * (singleW + 3)}
									y={yPos(val)}
									width={singleW}
									height={barH(val)}
									rx="4"
									fill={chartColor(s.colorToken, si)}
									fill-opacity={hoveredIdx === null || isHovered ? 0.92 : 0.45}
								/>
							{/each}
						{/if}

						<text
							x={padLeft + ri * slotW + slotW / 2}
							y={height - 8}
							text-anchor="middle"
							class="fill-muted-foreground text-[10px]"
						>
							{String(row[props.xKey] ?? '').slice(0, 14)}
						</text>
					</g>
				{/each}
			</svg>

			{#if hoveredIdx !== null && rows[hoveredIdx]}
				{@const row = rows[hoveredIdx]}
				<div
					class="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted/60 px-3 py-1.5 text-xs"
				>
					<span class="font-medium">{String(row[props.xKey] ?? '')}</span>
					<div class="flex flex-wrap items-center gap-3 tabular-nums">
						{#each seriesList as s, si (s.key)}
							<span class="inline-flex items-center gap-1.5">
								<span
									class="inline-block size-2 rounded-full"
									style={`background:${chartColor(s.colorToken, si)}`}
								></span>
								<span class="text-muted-foreground">{s.label}:</span>
								<span class="font-semibold">
									{formatNumber(num(row, s.key), props.valuePrefix ?? '', props.valueSuffix ?? '')}
								</span>
							</span>
						{/each}
					</div>
				</div>
			{/if}
		</div>
	{/if}
</section>
