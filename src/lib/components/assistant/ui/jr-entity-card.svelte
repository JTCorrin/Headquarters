<script lang="ts">
	import { getActionContext, type BaseComponentProps } from '@json-render/svelte';
	import StatusBadge from '$lib/components/crm/status-badge.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import ArrowUpRightIcon from '@lucide/svelte/icons/arrow-up-right';
	import SparklesIcon from '@lucide/svelte/icons/sparkles';
	import { isSafeAppHref, isSafeExternalHref } from './format.js';

	interface EntityField {
		label: string;
		value: string;
	}

	interface EntityAction {
		label: string;
		variant?: 'default' | 'outline' | 'secondary' | 'ghost';
		action: 'ask_ai' | 'navigate' | 'open_url';
		prompt?: string;
		href?: string;
	}

	let {
		props
	}: BaseComponentProps<{
		entityType: string;
		title: string;
		subtitle?: string;
		status?: string;
		href?: string;
		fields?: EntityField[];
		actions?: EntityAction[];
	}> = $props();

	const actionCtx = getActionContext();

	function triggerAction(item: EntityAction) {
		if (item.action === 'ask_ai' && item.prompt) {
			void actionCtx.execute({ action: 'ask_ai', params: { prompt: item.prompt } });
		} else if (item.action === 'navigate' && isSafeAppHref(item.href)) {
			void actionCtx.execute({ action: 'navigate', params: { href: item.href } });
		} else if (item.action === 'open_url' && isSafeExternalHref(item.href)) {
			void actionCtx.execute({ action: 'open_url', params: { href: item.href } });
		}
	}
</script>

<section class="rounded-2xl bg-card p-4 ring-1 ring-foreground/8 dark:ring-foreground/12">
	<div class="flex items-start justify-between gap-3">
		<div class="min-w-0">
			<div class="flex flex-wrap items-center gap-2">
				<Badge variant="outline" class="text-[10px] tracking-wide uppercase">
					{props.entityType}
				</Badge>
				{#if props.status}
					<StatusBadge status={props.status} />
				{/if}
			</div>
			{#if isSafeAppHref(props.href)}
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a
					href={props.href}
					class="mt-1.5 inline-flex items-center gap-1 text-base font-semibold tracking-tight hover:underline"
				>
					<span class="truncate">{props.title}</span>
					<ArrowUpRightIcon class="size-3.5 shrink-0 text-muted-foreground" />
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			{:else}
				<h3 class="mt-1.5 truncate text-base font-semibold tracking-tight">{props.title}</h3>
			{/if}
			{#if props.subtitle}
				<p class="mt-0.5 truncate text-xs text-muted-foreground">{props.subtitle}</p>
			{/if}
		</div>
	</div>

	{#if props.fields && props.fields.length > 0}
		<dl class="mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5 border-t pt-3 sm:grid-cols-3">
			{#each props.fields as field, idx (field.label + idx)}
				<div class="min-w-0">
					<dt class="text-[11px] font-medium text-muted-foreground">{field.label}</dt>
					<dd class="mt-0.5 truncate text-sm font-medium tabular-nums">{field.value}</dd>
				</div>
			{/each}
		</dl>
	{/if}

	{#if props.actions && props.actions.length > 0}
		<div class="mt-3.5 flex flex-wrap gap-2 border-t pt-3">
			{#each props.actions as item, idx (item.label + idx)}
				<Button
					type="button"
					size="sm"
					variant={item.variant ?? 'outline'}
					class="h-7 rounded-full px-3 text-xs"
					onclick={() => triggerAction(item)}
				>
					{#if item.action === 'ask_ai'}
						<SparklesIcon class="mr-1 size-3" />
					{/if}
					{item.label}
				</Button>
			{/each}
		</div>
	{/if}
</section>
