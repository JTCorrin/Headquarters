<script lang="ts">
	import { resolve } from '$app/paths';
	import * as Table from '$lib/components/ui/table/index.js';
	import * as Tabs from '$lib/components/ui/tabs/index.js';
	import { invoiceTotals, type MoneySummaryItem as Item } from '$lib/crm/client-money-tab.js';
	import { formatDashboardMoney as formatMoney } from '$lib/crm/dashboard-money.js';
	import StatusBadge from './status-badge.svelte';
	import { cn } from '$lib/utils.js';

	export type MoneySummaryItem = Item;
	export interface MoneySummaryProps {
		items: MoneySummaryItem[];
		failed?: string[];
		emptyMessage?: string;
		class?: string;
	}

	let {
		items,
		failed = [],
		emptyMessage = 'No quotes, invoices, or payments yet.',
		class: className
	}: MoneySummaryProps = $props();

	const invoices = $derived(items.filter((item) => item.kind === 'invoice'));
	const totals = $derived(invoiceTotals(invoices));
	const metrics = [
		{ key: 'outstanding', label: 'Outstanding' },
		{ key: 'overdue', label: 'Of which overdue' },
		{ key: 'paid', label: 'Paid on invoices' }
	] as const;
	const views = $derived(
		[
			{ name: 'Invoices', rows: invoices.filter((item) => item.group !== 'void') },
			{ name: 'Payments', rows: items.filter((item) => item.kind === 'payment') },
			{ name: 'Quotes', rows: items.filter((item) => item.kind === 'quote') },
			{ name: 'Voided', rows: invoices.filter((item) => item.group === 'void') }
		].filter((view) => view.rows.length)
	);
	const green = 'text-emerald-700 dark:text-emerald-400';
	const red = 'text-red-700 dark:text-red-400';
	const link = 'font-medium underline-offset-4 hover:underline focus-visible:underline';
</script>

<div class={cn('min-h-0 space-y-5 overflow-y-auto pb-5', className)}>
	{#if failed.length}
		<p role="alert" class="text-sm text-destructive">
			Could not load {failed.join(', ')}. Reopen Money to retry.
		</p>
	{/if}
	{#if totals.size}
		<dl
			class="grid gap-3 rounded-2xl border bg-card p-4 sm:grid-cols-3 sm:gap-0 sm:divide-x sm:py-5"
		>
			{#each metrics as metric (metric.key)}
				<div class="flex items-baseline justify-between gap-2 sm:block sm:px-4">
					<dt class="text-sm text-muted-foreground">{metric.label}</dt>
					<dd
						class="text-right font-semibold tracking-tight tabular-nums sm:mt-1 sm:text-left sm:text-xl"
					>
						{#each totals as [currency, values] (currency)}
							<div
								class={cn(
									metric.key === 'paid' && green,
									metric.key === 'overdue' && values.overdue > 0 && red
								)}
							>
								{formatMoney(values[metric.key], currency)}
							</div>
						{/each}
					</dd>
				</div>
			{/each}
		</dl>
	{/if}

	{#if views.length}
		<Tabs.Root value={views[0].name} class="gap-3">
			<Tabs.List aria-label="Financial records" class="max-w-full justify-start overflow-x-auto">
				{#each views as view (view.name)}
					<Tabs.Trigger class="max-sm:px-2 max-sm:text-xs" value={view.name}
						>{view.name}<span class="hidden text-xs tabular-nums opacity-70 sm:inline"
							>{view.rows.length}</span
						></Tabs.Trigger
					>
				{/each}
			</Tabs.List>
			{#each views as view (view.name)}
				<Tabs.Content value={view.name} class="overflow-hidden rounded-2xl border bg-card">
					{@const isInvoice = view.name === 'Invoices'}
					{@const isPayment = view.name === 'Payments'}
					<Table.Root aria-label={view.name} class="tabular-nums">
						<Table.Header class="bg-muted/50 text-xs">
							<Table.Row>
								<Table.Head
									>{isPayment
										? 'Payment'
										: view.name === 'Quotes'
											? 'Quote'
											: 'Invoice'}</Table.Head
								>
								<Table.Head class="hidden md:table-cell"
									>{isPayment ? 'Received' : 'Issued'}</Table.Head
								>
								{#if isInvoice}<Table.Head class="hidden md:table-cell">Due</Table.Head>{/if}
								<Table.Head class="hidden md:table-cell">Status</Table.Head>
								{#if isPayment}<Table.Head class="hidden md:table-cell">Applied to</Table.Head>{/if}
								<Table.Head class={cn('text-right', isInvoice && 'hidden md:table-cell')}
									>Total</Table.Head
								>
								{#if isInvoice}
									<Table.Head class="hidden text-right md:table-cell">Paid</Table.Head>
									<Table.Head class="text-right">Balance</Table.Head>
								{/if}
							</Table.Row>
						</Table.Header>
						<Table.Body>
							{#each view.rows as item (item.id)}
								{@const paid = item.kind === 'invoice' && item.group === 'paid'}
								{@const overdue = item.kind === 'invoice' && item.group === 'overdue'}
								{#snippet badge()}
									<StatusBadge
										status={item.status}
										class={cn(
											paid &&
												'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
											overdue && 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300'
										)}
									/>
								{/snippet}
								{#snippet applied()}
									{#if item.kind === 'payment'}
										{#each item.invoices as invoice (invoice)}
											<div>
												<a href={invoice.href && resolve(invoice.href)} class={link}
													>{invoice.label}</a
												>
												· {invoice.amount}
											</div>
										{:else}
											<span class="text-muted-foreground">—</span>
										{/each}
									{/if}
								{/snippet}
								<Table.Row data-testid="money-summary-row">
									<Table.Cell class="max-w-64 [overflow-wrap:anywhere] whitespace-normal">
										{#if item.href}
											<a href={resolve(item.href)} class={link}>{item.label}</a>
										{:else}
											<span class="font-medium">{item.label}</span>
										{/if}
										{#if item.kind === 'invoice' && item.voidReason}
											<p class="text-xs text-muted-foreground">{item.voidReason}</p>
										{/if}
										<div class="mt-1 space-y-1 text-xs md:hidden">
											<p class={overdue ? red : 'text-muted-foreground'}>
												{isInvoice && item.kind === 'invoice' ? 'Due ' + item.due : item.date}
											</p>
											{@render badge()}
											{@render applied()}
										</div>
										{#if item.kind === 'invoice' && item.payments.length}
											<details class="mt-1 text-xs text-muted-foreground">
												<summary class="cursor-pointer hover:text-foreground"
													>{item.payments.length}
													{item.payments.length === 1 ? 'payment' : 'payments'}</summary
												>
												{#each item.payments as receipt (receipt)}
													<p class="mt-1">
														{receipt.label} · <span class={green}>{receipt.amount}</span>
													</p>
												{/each}
											</details>
										{/if}
									</Table.Cell>
									<Table.Cell class="hidden text-muted-foreground md:table-cell"
										>{item.date}</Table.Cell
									>
									{#if isInvoice && item.kind === 'invoice'}
										<Table.Cell class={cn('hidden md:table-cell', overdue && red)}
											>{item.due}</Table.Cell
										>
									{/if}
									<Table.Cell class="hidden md:table-cell">{@render badge()}</Table.Cell>
									{#if isPayment}<Table.Cell class="hidden md:table-cell"
											>{@render applied()}</Table.Cell
										>{/if}
									{#if isInvoice && item.kind === 'invoice'}
										<Table.Cell class="hidden text-right md:table-cell">{item.amount}</Table.Cell>
										<Table.Cell
											class={cn('hidden text-right md:table-cell', item.paidCents > 0 && green)}
										>
											{item.group === 'draft' ? '—' : formatMoney(item.paidCents, item.currency)}
										</Table.Cell>
										<Table.Cell class="text-right">
											<span class={cn('font-semibold', overdue && red, paid && green)}>
												{item.group === 'draft'
													? '—'
													: formatMoney(item.balanceCents, item.currency)}
											</span>
											<div class="mt-1 text-xs text-muted-foreground md:hidden">
												<p>Total {item.amount}</p>
												{#if item.paidCents > 0}<p class={green}>
														Paid {formatMoney(item.paidCents, item.currency)}
													</p>{/if}
											</div>
										</Table.Cell>
									{:else}
										<Table.Cell class="text-right font-medium">{item.amount}</Table.Cell>
									{/if}
								</Table.Row>
							{/each}
						</Table.Body>
					</Table.Root>
				</Tabs.Content>
			{/each}
		</Tabs.Root>
	{:else if !failed.length}
		<p class="text-sm text-muted-foreground">{emptyMessage}</p>
	{/if}
</div>
