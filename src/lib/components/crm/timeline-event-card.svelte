<script lang="ts">
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Card from '$lib/components/ui/card/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Textarea } from '$lib/components/ui/textarea/index.js';
	import { cn } from '$lib/utils.js';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import {
		timelineKindLabel,
		timelineKindMarkerClass,
		type TimelineEventKind
	} from './timeline-kinds.js';
	import { renderTimelineMarkdown, timelineAccentMarkerClass } from './timeline-accents.js';
	import TimelineIcon from './timeline-icon.svelte';

	export interface TimelineEventEditPatch {
		title: string;
		body: string | null;
	}

	export interface TimelineEventCardProps {
		kind: TimelineEventKind | string;
		title: string;
		body?: string;
		occurredAt: string;
		editedAt?: string;
		actor?: string;
		accent?: string;
		icon?: string;
		/** Deep-link to the related entity profile (org Home feed). */
		href?: string;
		/** Hide the connecting rail below this event (last item). */
		isLast?: boolean;
		/** Start expanded (also expands on hover/focus by default). */
		defaultExpanded?: boolean;
		/** Mentions deep-link target — scroll/highlight this card. */
		highlighted?: boolean;
		/** Stable id for `?timeline=` deep-links. */
		eventId?: string;
		/** Whether this card represents a user/agent-editable timeline note. */
		editable?: boolean;
		/** Callback to persist an inline edit. */
		onEdit?: (patch: TimelineEventEditPatch) => void | Promise<void>;
		class?: string;
	}

	let {
		kind,
		title,
		body,
		occurredAt,
		editedAt,
		actor,
		accent,
		icon,
		href,
		isLast = false,
		defaultExpanded = false,
		highlighted = false,
		eventId,
		editable = false,
		onEdit,
		class: className
	}: TimelineEventCardProps = $props();

	let rootEl = $state<HTMLElement | null>(null);
	let editing = $state(false);
	let draftTitle = $state('');
	let draftBody = $state('');
	let saving = $state(false);
	let editError = $state<string | null>(null);

	$effect(() => {
		if (!highlighted || !rootEl) return;
		rootEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
	});

	const kindLabel = $derived(timelineKindLabel(kind));
	const markerClass = $derived(timelineAccentMarkerClass(accent) ?? timelineKindMarkerClass(kind));
	const hasBody = $derived(!!body?.trim());
	const looksLikeMarkdown = $derived(
		!!body && /(\*\*|`|^[-*]\s|^#{1,3}\s|\[.+\]\(https?:\/\/|(^|[^*])\*[^*\n]+\*(?!\*))/m.test(body)
	);
	const canEdit = $derived(Boolean(editable && onEdit));

	function startEdit() {
		draftTitle = title;
		draftBody = body ?? '';
		editError = null;
		editing = true;
	}

	function cancelEdit() {
		editing = false;
		editError = null;
	}

	async function saveEdit(event: SubmitEvent) {
		event.preventDefault();
		if (!onEdit || saving) return;
		const cleanTitle = draftTitle.trim();
		if (!cleanTitle) {
			editError = 'Title is required.';
			return;
		}
		saving = true;
		editError = null;
		try {
			await onEdit({
				title: cleanTitle,
				body: draftBody.trim() ? draftBody.trim() : null
			});
			editing = false;
		} catch (error) {
			editError = error instanceof Error ? error.message : 'Could not save edit.';
		} finally {
			saving = false;
		}
	}
</script>

<article
	bind:this={rootEl}
	id={eventId ? `timeline-event-${eventId}` : undefined}
	data-testid={eventId ? `timeline-event-${eventId}` : undefined}
	data-highlighted={highlighted ? 'true' : undefined}
	class={cn(
		'group/timeline-card relative flex gap-3',
		hasBody && 'cursor-default',
		highlighted && 'rounded-3xl ring-2 ring-foreground/30 ring-offset-2 ring-offset-background',
		className
	)}
>
	<div class="flex w-3 shrink-0 flex-col items-center">
		<span
			class={cn(
				'mt-3 size-2.5 rounded-full ring-4 ring-background transition-transform duration-300 ease-out',
				'group-focus-within/timeline-card:scale-125 group-hover/timeline-card:scale-125',
				markerClass
			)}
			aria-hidden="true"
		></span>
		{#if !isLast}
			<span class="mt-1 w-px flex-1 bg-border" aria-hidden="true"></span>
		{/if}
	</div>

	<Card.Root
		class={cn(
			'mb-3 min-w-0 flex-1 transition-[box-shadow,transform] duration-300 ease-out',
			'group-hover/timeline-card:-translate-y-0.5 group-hover/timeline-card:shadow-lg',
			'group-focus-within/timeline-card:-translate-y-0.5 group-focus-within/timeline-card:shadow-lg'
		)}
		size="sm"
		tabindex={hasBody && !editing ? 0 : undefined}
	>
		<Card.Header class="gap-1.5">
			<div class="flex items-start gap-2">
				{#if icon}
					<span
						class="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
					>
						<TimelineIcon name={icon} />
					</span>
				{/if}
				<div class="min-w-0 flex-1 space-y-1.5">
					<div class="flex items-center justify-between gap-2">
						<p class="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
							{occurredAt} · {kindLabel}
							{#if actor}
								<span class="tracking-normal normal-case"> · {actor}</span>
							{/if}
							{#if editedAt}
								<span
									class="tracking-normal text-muted-foreground/80 normal-case"
									title={`Last edited ${editedAt}`}
									data-testid="timeline-event-edited"
								>
									· Edited {editedAt}
								</span>
							{/if}
						</p>
						{#if canEdit && !editing}
							<Button
								type="button"
								variant="ghost"
								size="sm"
								class="h-6 gap-1 px-1.5 text-[11px] text-muted-foreground opacity-0 transition-opacity group-focus-within/timeline-card:opacity-100 group-hover/timeline-card:opacity-100 hover:text-foreground focus-visible:opacity-100"
								onclick={startEdit}
								aria-label="Edit timeline note"
								data-testid="timeline-event-edit-btn"
							>
								<PencilIcon class="size-3" />
								<span>Edit</span>
							</Button>
						{/if}
					</div>

					{#if editing}
						<form class="space-y-2 pt-1" onsubmit={saveEdit} data-testid="timeline-event-edit-form">
							<Input
								bind:value={draftTitle}
								placeholder="Note title"
								maxlength={200}
								required
								class="h-8 text-sm font-medium"
							/>
							<Textarea
								bind:value={draftBody}
								rows={5}
								maxlength={20000}
								placeholder="Supports Markdown: **bold**, *italic*, `code`, # headings, - bullet lists, [links](https://...)"
								class="font-mono text-xs leading-relaxed"
							/>
							{#if editError}
								<p class="text-xs text-destructive" role="alert">{editError}</p>
							{/if}
							<div class="flex items-center justify-between gap-2">
								<span class="text-[11px] text-muted-foreground">
									Markdown supported · Edit logged to Audit Log
								</span>
								<div class="flex items-center gap-1.5">
									<Button
										type="button"
										variant="ghost"
										size="sm"
										class="h-7 px-2.5 text-xs"
										disabled={saving}
										onclick={cancelEdit}
									>
										Cancel
									</Button>
									<Button type="submit" size="sm" class="h-7 px-2.5 text-xs" disabled={saving}>
										{saving ? 'Saving…' : 'Save'}
									</Button>
								</div>
							</div>
						</form>
					{:else}
						<Card.Title class="text-base font-semibold">
							{#if href}
								<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
								<a {href} class="outline-none hover:underline focus-visible:underline">
									{title}
								</a>
							{:else}
								{title}
							{/if}
						</Card.Title>
						{#if hasBody}
							<div
								class={cn(
									'grid transition-[grid-template-rows,opacity] duration-300 ease-out',
									defaultExpanded
										? 'grid-rows-[1fr] opacity-100'
										: 'grid-rows-[0fr] opacity-70 group-focus-within/timeline-card:grid-rows-[1fr] group-focus-within/timeline-card:opacity-100 group-hover/timeline-card:grid-rows-[1fr] group-hover/timeline-card:opacity-100'
								)}
							>
								<div class="overflow-hidden">
									{#if looksLikeMarkdown}
										<div class="pt-1 text-sm leading-relaxed text-muted-foreground [&_a]:underline">
											<!-- eslint-disable-next-line svelte/no-at-html-tags -->
											{@html renderTimelineMarkdown(body ?? '')}
										</div>
									{:else}
										<Card.Description class="pt-1 text-sm leading-relaxed">
											{body}
										</Card.Description>
									{/if}
								</div>
							</div>
							{#if !defaultExpanded}
								<p
									class="text-[11px] text-muted-foreground transition-opacity duration-200 group-focus-within/timeline-card:opacity-0 group-hover/timeline-card:opacity-0"
								>
									Hover to expand
								</p>
							{/if}
						{/if}
					{/if}
				</div>
			</div>
		</Card.Header>
	</Card.Root>
</article>
