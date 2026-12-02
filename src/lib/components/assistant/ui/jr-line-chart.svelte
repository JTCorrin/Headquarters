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
		area?: boolean;
		valuePrefix?: string;
		valueSuffix?: string;
	}> = $props();

	let hoveredIdx = $state<number | null>(null);

	const rows = $derived(Array.isArray(props.data) ? props.data : []);
	const seriesList = $derived(Array.isArray(props.series) ? props.series : []);

	const width = 560;
	const height = 200;
	const padLeft = 48;
	const padRight = 16;
	const padTop = 14;
	const padBottom = 28;
	const plotW = width - padLeft - padRight;
	const plotH = height - padTop - padBottom;

	function num(row: Record<string, unknown>, key: string): number {
		const v = Number(row[key] ?? 0);
		return Number.isFinite(v) ? v : 0;
	}

	const maxVal = $derived.by(() => {
		let max = 1;
		for (const row of rows) {
			for (const s of seriesList) {
				const v = num(row, s.key);
				if (v > max) max = v;
			}
		}
		return max;
	});

	const ticks = $derived([0, 0.25, 0.5, 0.75, 1].map((t) => maxVal * t));

	function xAt(index: number): number {
		if (rows.length <= 1) return padLeft + plotW / 2;
		return padLeft + (index / (rows.length - 1)) * plotW;
	}

	function yAt(val: number): number {
		return padTop + plotH - (Math.max(0, val) / maxVal) * plotH;
	}

	function linePath(key: string): string {
		return rows
			.map(
				(row, idx) =>
					`${idx === 0 ? 'M' : 'L'}${xAt(idx).toFixed(1)},${yAt(num(row, key)).toFixed(1)}`
			)
			.join(' ');
	}

	function areaPath(key: string): string {
		if (rows.length === 0) return '';
		const base = padTop + plotH;
		const line = linePath(key);
		return `${line} L${xAt(rows.length - 1).toFixed(1)},${base.toFixed(1)} L${xAt(0).toFixed(1)},${base.toFixed(1)} Z`;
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
		{#if seriesList.length > 0}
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
		<p class="py-6 text-center text-sm text-muted-foreground">No trend data available.</p>
	{:else}
		<svg viewBox={`0 0 ${width} ${height}`} class="h-52 w-full overflow-visible" role="img">
			<title>{props.title}</title>
			{#each ticks as tick, ti (ti)}
				{@const y = yAt(tick)}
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

			{#each seriesList as s, si (s.key)}
				{@const color = chartColor(s.colorToken, si)}
				{#if props.area}
					<path d={areaPath(s.key)} fill={color} fill-opacity="0.14" />
				{/if}
				<path
					d={linePath(s.key)}
					fill="none"
					stroke={color}
					stroke-width="2.25"
					stroke-linecap="round"
					stroke-linejoin="round"
				/>
			{/each}

			{#each rows as row, ri (ri)}
				{@const cx = xAt(ri)}
				{@const isHovered = hoveredIdx === ri}
				{@const hitW = rows.length > 1 ? plotW / (rows.length - 1) : plotW}
				<!-- svelte-ignore a11y_no_static_element_interactions -->
				<g onmouseenter={() => (hoveredIdx = ri)} onmouseleave={() => (hoveredIdx = null)}>
					{#if isHovered}
						<line
							x1={cx}
							x2={cx}
							y1={padTop}
							y2={padTop + plotH}
							stroke="currentColor"
							stroke-opacity="0.2"
							stroke-dasharray="3 3"
						/>
					{/if}
					{#each seriesList as s, si (s.key)}
						<circle
							{cx}
							cy={yAt(num(row, s.key))}
							r={isHovered ? 4.5 : 2.75}
							fill={chartColor(s.colorToken, si)}
							stroke="var(--card)"
							stroke-width="1.5"
						/>
					{/each}
					<rect x={cx - hitW / 2} y={padTop} width={hitW} height={plotH} fill="transparent" />
					<text
						x={cx}
						y={height - 8}
						text-anchor="middle"
						class="fill-muted-foreground text-[10px]"
					>
						{String(row[props.xKey] ?? '').slice(0, 12)}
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
	{/if}
</section>
