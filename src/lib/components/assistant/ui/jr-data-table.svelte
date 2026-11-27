<script lang="ts">
	import type { BaseComponentProps } from '@json-render/svelte';
	import StatusBadge from '$lib/components/crm/status-badge.svelte';
	import * as Table from '$lib/components/ui/table/index.js';
	import ArrowUpDownIcon from '@lucide/svelte/icons/arrow-up-down';
	import { cn } from '$lib/utils.js';
	import { formatCurrencyValue, formatDateValue, formatNumber, isSafeAppHref } from './format.js';

	interface TableColumn {
		key: string;
		label: string;
		format?: 'text' | 'currency' | 'number' | 'date' | 'status' | 'link';
		align?: 'left' | 'right';
		hrefKey?: string;
	}

	let {
		props
	}: BaseComponentProps<{
		title?: string;
		subtitle?: string;
		columns: TableColumn[];
		rows: Record<string, unknown>[];
		currency?: string;
		emptyMessage?: string;
	}> = $props();

	let sortKey = $state<string | null>(null);
	let sortDir = $state<'asc' | 'desc'>('asc');

	function toggleSort(key: string) {
		if (sortKey === key) {
			sortDir = sortDir === 'asc' ? 'desc' : 'asc';
		} else {
			sortKey = key;
			sortDir = 'asc';
		}
	}

	const sortedRows = $derived.by(() => {
		const rows = Array.isArray(props.rows) ? props.rows : [];
		if (!sortKey) return rows;
		const key = sortKey;
		const dir = sortDir === 'asc' ? 1 : -1;
		return [...rows].sort((a, b) => {
			const av = a[key];
			const bv = b[key];
			if (av == null && bv == null) return 0;
			if (av == null) return 1;
			if (bv == null) return -1;
			if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
			return String(av).localeCompare(String(bv), undefined, { numeric: true }) * dir;
		});
	});

	function cellText(col: TableColumn, value: unknown): string {
		if (value == null || value === '') return '—';
		switch (col.format) {
			case 'currency':
				return formatCurrencyValue(value, props.currency ?? 'GBP');
			case 'number':
				return formatNumber(value);
			case 'date':
				return formatDateValue(value);
			default:
				return String(value);
		}
	}
</script>

<section
	class="overflow-hidden rounded-2xl bg-card ring-1 ring-foreground/8 dark:ring-foreground/12"
>
	{#if props.title || props.subtitle}
		<div class="border-b px-4 py-3">
			{#if props.title}
				<h3 class="text-sm font-semibold tracking-tight">{props.title}</h3>
			{/if}
			{#if props.subtitle}
				<p class="mt-0.5 text-xs text-muted-foreground">{props.subtitle}</p>
			{/if}
		</div>
	{/if}

	{#if sortedRows.length === 0}
		<p class="px-4 py-6 text-center text-sm text-muted-foreground">
			{props.emptyMessage ?? 'No matching records.'}
		</p>
	{:else}
		<div class="overflow-x-auto">
			<Table.Root>
				<Table.Header>
					<Table.Row class="hover:bg-transparent">
						{#each props.columns ?? [] as col (col.key)}
							<Table.Head
								class={cn(
									'h-9 px-3 text-[11px] font-medium tracking-wide uppercase',
									col.align === 'right' || col.format === 'currency' || col.format === 'number'
										? 'text-right'
										: 'text-left'
								)}
							>
								<button
									type="button"
									class="inline-flex items-center gap-1 hover:text-foreground"
									onclick={() => toggleSort(col.key)}
								>
									<span>{col.label}</span>
									<ArrowUpDownIcon class="size-3 opacity-50" />
								</button>
							</Table.Head>
						{/each}
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each sortedRows as row, rowIdx (rowIdx)}
						<Table.Row>
							{#each props.columns ?? [] as col (col.key)}
								{@const raw = row[col.key]}
								{@const hrefVal = col.hrefKey ? String(row[col.hrefKey] ?? '') : undefined}
								<Table.Cell
									class={cn(
										'px-3 py-2.5 text-sm',
										col.align === 'right' || col.format === 'currency' || col.format === 'number'
											? 'text-right tabular-nums'
											: 'text-left'
									)}
								>
									{#if col.format === 'status' && raw != null && String(raw).trim()}
										<StatusBadge status={String(raw)} />
									{:else if col.format === 'link' && isSafeAppHref(hrefVal)}
										<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
										<a href={hrefVal} class="font-medium text-foreground hover:underline">
											{cellText(col, raw)}
										</a>
									{:else}
										{cellText(col, raw)}
									{/if}
								</Table.Cell>
							{/each}
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		</div>
	{/if}
</section>
