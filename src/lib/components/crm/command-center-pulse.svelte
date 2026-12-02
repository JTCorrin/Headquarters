<script lang="ts">
	import type {
		DashboardAttentionItem,
		DashboardMeeting,
		DashboardStat
	} from './dashboard-page.svelte';
	import type { TaskListItem } from '$lib/schemas/task.js';
	import { cn } from '$lib/utils.js';
	import AlertTriangleIcon from '@lucide/svelte/icons/triangle-alert';
	import CalendarClockIcon from '@lucide/svelte/icons/calendar-clock';
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
	import ChevronUpIcon from '@lucide/svelte/icons/chevron-up';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import SparklesIcon from '@lucide/svelte/icons/sparkles';
	import TrendingUpIcon from '@lucide/svelte/icons/trending-up';
	import WalletIcon from '@lucide/svelte/icons/wallet';

	export interface CommandCenterPulseProps {
		stats: DashboardStat[];
		attentionItems: DashboardAttentionItem[];
		openTasks: TaskListItem[];
		overdueTaskCount: number;
		upcomingMeetings: DashboardMeeting[];
		financialOnly?: boolean;
		loading?: boolean;
		collapsed?: boolean;
		onAskPrompt: (prompt: string) => void;
		onRefresh?: () => void;
		class?: string;
	}

	let {
		stats,
		attentionItems,
		openTasks,
		overdueTaskCount,
		upcomingMeetings,
		financialOnly = false,
		loading = false,
		collapsed = $bindable(false),
		onAskPrompt,
		onRefresh,
		class: className
	}: CommandCenterPulseProps = $props();

	const primaryStat = $derived(stats[0] ?? { label: 'Outstanding', value: '—', hint: 'Loading…' });
	const secondaryStat = $derived(stats[1] ?? { label: 'Overdue', value: '—' });
	const cashStat = $derived(stats[2] ?? { label: 'Cash (30d)', value: '—' });
	const bookedStat = $derived(stats[3] ?? null);

	const topAttention = $derived(attentionItems[0] ?? null);
	const nextMeeting = $derived(upcomingMeetings[0] ?? null);

	const hasOverdue = $derived(
		overdueTaskCount > 0 ||
			attentionItems.length > 0 ||
			(secondaryStat.value !== '0' &&
				secondaryStat.value !== '—' &&
				secondaryStat.value !== '£0' &&
				secondaryStat.value !== '$0' &&
				secondaryStat.value !== '€0' &&
				!secondaryStat.value.endsWith(' 0'))
	);
</script>

<section
	class={cn('shrink-0 border-b border-border/60 bg-background/80 backdrop-blur-sm', className)}
	data-testid="command-center-pulse"
>
	<div class="mx-auto w-full max-w-4xl px-4 py-2.5 sm:px-6">
		<div class="flex items-center justify-between gap-2">
			<button
				type="button"
				onclick={() => (collapsed = !collapsed)}
				class="inline-flex items-center gap-1.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase transition-colors hover:text-foreground"
				data-testid="pulse-collapse-toggle"
			>
				{#if collapsed}
					<ChevronDownIcon class="size-3.5" />
				{:else}
					<ChevronUpIcon class="size-3.5" />
				{/if}
				<span>Pulse</span>
				{#if collapsed}
					<span class="ml-1 font-normal text-foreground/80 normal-case">
						· {primaryStat.label}
						{primaryStat.value}
						· {attentionItems.length} attention{#if !financialOnly}
							· {openTasks.length} tasks{/if}
					</span>
				{/if}
			</button>

			{#if onRefresh}
				<button
					type="button"
					onclick={onRefresh}
					disabled={loading}
					aria-label="Refresh pulse"
					class="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
				>
					<RefreshCwIcon class={cn('size-3', loading && 'animate-spin')} />
					<span class="hidden sm:inline">Refresh</span>
				</button>
			{/if}
		</div>

		{#if !collapsed}
			<div
				class={cn(
					'mt-2 grid grid-cols-2 gap-2.5',
					financialOnly ? 'lg:grid-cols-3' : 'lg:grid-cols-4'
				)}
			>
				<!-- Card 1: Receivables / Primary -->
				<button
					type="button"
					onclick={() =>
						onAskPrompt(
							'Show me all unpaid and overdue invoices in a table with client names, due dates, and balances, plus who I should chase first.'
						)}
					class="group flex flex-col justify-between rounded-2xl bg-card p-3 text-left ring-1 ring-foreground/8 transition-all hover:bg-muted/40 hover:ring-foreground/20 dark:ring-foreground/12"
				>
					<div class="flex items-center justify-between gap-2">
						<span
							class="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground"
						>
							<WalletIcon class="size-3.5" />
							{primaryStat.label}
						</span>
						<SparklesIcon
							class="size-3 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
						/>
					</div>
					<p class="mt-1.5 truncate text-lg font-semibold tracking-tight tabular-nums">
						{primaryStat.value}
					</p>
					<p class="mt-0.5 truncate text-[11px] text-muted-foreground">
						{secondaryStat.label}:
						<span class="font-medium text-foreground/80">{secondaryStat.value}</span>
					</p>
				</button>

				<!-- Card 2: Cashflow -->
				<button
					type="button"
					onclick={() =>
						onAskPrompt(
							financialOnly
								? 'Plot a Cash vs Booked trend chart over the last 6 months and summarize monthly cashflow.'
								: 'Plot a Cash vs Booked trend chart over the last 6 months and summarize my cashflow and quote pipeline.'
						)}
					class="group flex flex-col justify-between rounded-2xl bg-card p-3 text-left ring-1 ring-foreground/8 transition-all hover:bg-muted/40 hover:ring-foreground/20 dark:ring-foreground/12"
				>
					<div class="flex items-center justify-between gap-2">
						<span
							class="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground"
						>
							<TrendingUpIcon class="size-3.5" />
							{cashStat.label}
						</span>
						<SparklesIcon
							class="size-3 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
						/>
					</div>
					<p class="mt-1.5 truncate text-lg font-semibold tracking-tight tabular-nums">
						{cashStat.value}
					</p>
					<p class="mt-0.5 truncate text-[11px] text-muted-foreground">
						{#if bookedStat}
							{bookedStat.label}:
							<span class="font-medium text-foreground/80">{bookedStat.value}</span>
						{:else}
							{cashStat.hint ?? 'Last 30 days'}
						{/if}
					</p>
				</button>

				<!-- Card 3: Needs Attention -->
				<button
					type="button"
					onclick={() =>
						onAskPrompt(
							financialOnly
								? 'Review overdue and due-soon invoices and open vendor bills that need accounting attention.'
								: 'Review everything that needs my attention right now (overdue invoices, expiring quotes, overdue tasks) and suggest the top next actions.'
						)}
					class="group flex flex-col justify-between rounded-2xl bg-card p-3 text-left ring-1 ring-foreground/8 transition-all hover:bg-muted/40 hover:ring-foreground/20 dark:ring-foreground/12"
				>
					<div class="flex items-center justify-between gap-2">
						<span
							class={cn(
								'inline-flex items-center gap-1.5 text-[11px] font-medium',
								hasOverdue ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground'
							)}
						>
							<AlertTriangleIcon class="size-3.5" />
							Attention
						</span>
						<SparklesIcon
							class="size-3 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
						/>
					</div>
					<p class="mt-1.5 truncate text-lg font-semibold tracking-tight tabular-nums">
						{attentionItems.length}
						<span class="text-xs font-normal text-muted-foreground">
							{attentionItems.length === 1 ? 'item' : 'items'}
						</span>
					</p>
					<p class="mt-0.5 truncate text-[11px] text-muted-foreground">
						{topAttention ? topAttention.label : 'All clear right now'}
					</p>
				</button>

				{#if !financialOnly}
					<!-- Card 4: Today (Tasks + Meetings) -->
					<button
						type="button"
						onclick={() =>
							onAskPrompt(
								'Show my open tasks as an interactive checklist and list my upcoming meetings.'
							)}
						class="group flex flex-col justify-between rounded-2xl bg-card p-3 text-left ring-1 ring-foreground/8 transition-all hover:bg-muted/40 hover:ring-foreground/20 dark:ring-foreground/12"
					>
						<div class="flex items-center justify-between gap-2">
							<span
								class="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground"
							>
								<CalendarClockIcon class="size-3.5" />
								Today
							</span>
							<SparklesIcon
								class="size-3 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
							/>
						</div>
						<p class="mt-1.5 truncate text-lg font-semibold tracking-tight tabular-nums">
							{openTasks.length}
							<span class="text-xs font-normal text-muted-foreground">
								{openTasks.length === 1 ? 'task' : 'tasks'}
							</span>
							{#if upcomingMeetings.length > 0}
								<span class="ml-1 text-xs font-normal text-muted-foreground">
									· {upcomingMeetings.length} mtg
								</span>
							{/if}
						</p>
						<p class="mt-0.5 truncate text-[11px] text-muted-foreground">
							{#if nextMeeting}
								Next: {nextMeeting.title}
							{:else if overdueTaskCount > 0}
								{overdueTaskCount} overdue
							{:else}
								No meetings ahead
							{/if}
						</p>
					</button>
				{/if}
			</div>
		{/if}
	</div>
</section>
