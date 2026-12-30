<script lang="ts">
	import { resolve } from '$app/paths';
	import type { ApiV1Client } from '$lib/api/v1/client.js';
	import { isApiClientError } from '$lib/api/v1/errors.js';
	import type {
		ApiAssistantJobCreateBody,
		ApiAssistantJobDeliveryChannel,
		ApiAssistantJobDetail,
		ApiAssistantJobFrequency,
		ApiAssistantJobScheduleType,
		ApiAssistantJobThreadMode,
		ApiAssistantScheduledJob
	} from '$lib/api/v1/types.js';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Label } from '$lib/components/ui/label/index.js';
	import * as Sheet from '$lib/components/ui/sheet/index.js';
	import { Textarea } from '$lib/components/ui/textarea/index.js';
	import { cn } from '$lib/utils.js';
	import BellIcon from '@lucide/svelte/icons/bell';
	import CalendarClockIcon from '@lucide/svelte/icons/calendar-clock';
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
	import ChevronUpIcon from '@lucide/svelte/icons/chevron-up';
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import MailIcon from '@lucide/svelte/icons/mail';
	import PauseIcon from '@lucide/svelte/icons/pause';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import PlayIcon from '@lucide/svelte/icons/play';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { toast } from 'svelte-sonner';

	export interface AssistantJobsDrawerProps {
		api: ApiV1Client;
		orgId: string;
		timezone?: string;
		role?: string;
		open?: boolean;
		onActiveCountChange?: (count: number) => void;
		onOpenThread?: (threadId: string) => void;
	}

	let {
		api,
		orgId,
		timezone = 'UTC',
		role = 'member',
		open = $bindable(false),
		onActiveCountChange,
		onOpenThread
	}: AssistantJobsDrawerProps = $props();

	const WEEKDAY_OPTIONS = [
		{ value: 1, label: 'Mon' },
		{ value: 2, label: 'Tue' },
		{ value: 3, label: 'Wed' },
		{ value: 4, label: 'Thu' },
		{ value: 5, label: 'Fri' },
		{ value: 6, label: 'Sat' },
		{ value: 7, label: 'Sun' }
	];

	let jobs = $state<ApiAssistantScheduledJob[]>([]);
	let agentEmailActive = $state(false);
	let agentEmailAddress = $state<string | null>(null);
	let loading = $state(false);
	let loadError = $state<string | null>(null);

	let view = $state<'list' | 'form'>('list');
	let editingJob = $state<ApiAssistantScheduledJob | null>(null);
	let saving = $state(false);
	let formError = $state<string | null>(null);

	// Form state
	let name = $state('');
	let prompt = $state('');
	let scheduleType = $state<ApiAssistantJobScheduleType>('recurring');
	let runAtLocal = $state('');
	let frequency = $state<ApiAssistantJobFrequency>('weekly');
	let intervalCount = $state(1);
	let weekdays = $state<number[]>([1]);
	let dayOfMonth = $state(1);
	let monthOfYear = $state(1);
	let localRunTime = $state('09:00');
	let jobTimezone = $state('UTC');
	let deliveryChannel = $state<ApiAssistantJobDeliveryChannel>('auto');
	let threadMode = $state<ApiAssistantJobThreadMode>('reuse_thread');

	// Per-job interactive states
	let busyJobId = $state<string | null>(null);
	let runningJobId = $state<string | null>(null);
	let expandedJobId = $state<string | null>(null);
	let jobDetails = $state<Record<string, ApiAssistantJobDetail>>({});
	let loadingDetailId = $state<string | null>(null);

	const canManageIntegrations = $derived(role === 'owner' || role === 'admin');

	function toLocalDatetimeInputValue(date: Date): string {
		const pad = (n: number) => String(n).padStart(2, '0');
		return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
	}

	function localDatetimeInputToIso(value: string): string | null {
		if (!value.trim()) return null;
		const parsed = new Date(value);
		if (Number.isNaN(parsed.getTime())) return null;
		return parsed.toISOString();
	}

	function resetFormForCreate() {
		editingJob = null;
		formError = null;
		name = '';
		prompt = '';
		scheduleType = 'recurring';
		const base = new Date(Date.now() + 24 * 60 * 60 * 1000);
		const tomorrow = new Date(
			base.getFullYear(),
			base.getMonth(),
			base.getDate(),
			base.getHours(),
			0,
			0,
			0
		);
		runAtLocal = toLocalDatetimeInputValue(tomorrow);
		frequency = 'weekly';
		intervalCount = 1;
		weekdays = [1];
		dayOfMonth = 1;
		monthOfYear = new Date().getMonth() + 1;
		localRunTime = '09:00';
		jobTimezone = timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
		deliveryChannel = 'auto';
		threadMode = 'reuse_thread';
		view = 'form';
	}

	function openFormForEdit(job: ApiAssistantScheduledJob) {
		editingJob = job;
		formError = null;
		name = job.name;
		prompt = job.prompt;
		scheduleType = job.schedule_type;
		runAtLocal = job.run_at
			? toLocalDatetimeInputValue(new Date(job.run_at))
			: toLocalDatetimeInputValue(new Date(Date.now() + 60 * 60 * 1000));
		frequency = job.frequency ?? 'daily';
		intervalCount = job.interval_count ?? 1;
		weekdays = job.weekdays && job.weekdays.length > 0 ? [...job.weekdays] : [1];
		dayOfMonth = job.day_of_month ?? 1;
		monthOfYear = job.month_of_year ?? 1;
		localRunTime = (job.local_run_time ?? '09:00:00').slice(0, 5);
		jobTimezone = job.timezone || timezone || 'UTC';
		deliveryChannel = job.delivery_channel;
		threadMode = job.thread_mode;
		view = 'form';
	}

	export async function refreshJobs() {
		if (!orgId) return;
		loading = true;
		loadError = null;
		try {
			const res = await api.assistantJobs.list({ limit: 50 });
			jobs = res.data;
			agentEmailActive = res.meta.agent_email_active;
			agentEmailAddress = res.meta.agent_email_address;
			onActiveCountChange?.(jobs.filter((j) => j.status === 'active').length);
		} catch (error) {
			if (isApiClientError(error) && error.isForbidden) {
				jobs = [];
				onActiveCountChange?.(0);
				return;
			}
			loadError = isApiClientError(error)
				? error.message || 'Could not load scheduled jobs.'
				: 'Could not load scheduled jobs.';
		} finally {
			loading = false;
		}
	}

	async function toggleExpandHistory(jobId: string) {
		if (expandedJobId === jobId) {
			expandedJobId = null;
			return;
		}
		expandedJobId = jobId;
		loadingDetailId = jobId;
		try {
			const detail = await api.assistantJobs.get(jobId);
			jobDetails = { ...jobDetails, [jobId]: detail };
		} catch {
			toast.error('Could not load run history.');
		} finally {
			loadingDetailId = null;
		}
	}

	function toggleWeekday(day: number) {
		if (weekdays.includes(day)) {
			if (weekdays.length > 1) {
				weekdays = weekdays.filter((d) => d !== day);
			}
		} else {
			weekdays = [...weekdays, day].sort((a, b) => a - b);
		}
	}

	async function handleSubmit(event: SubmitEvent) {
		event.preventDefault();
		formError = null;

		const cleanName = name.trim();
		const cleanPrompt = prompt.trim();
		if (!cleanName) {
			formError = 'Please enter a job name.';
			return;
		}
		if (!cleanPrompt) {
			formError = 'Please enter instructions for the assistant.';
			return;
		}

		const body: ApiAssistantJobCreateBody = {
			name: cleanName,
			prompt: cleanPrompt,
			schedule_type: scheduleType,
			timezone: jobTimezone.trim() || timezone || 'UTC',
			delivery_channel: deliveryChannel,
			thread_mode: threadMode
		};

		if (scheduleType === 'once') {
			const iso = localDatetimeInputToIso(runAtLocal);
			if (!iso) {
				formError = 'Please pick a valid future date and time.';
				return;
			}
			body.run_at = iso;
		} else {
			body.frequency = frequency;
			body.interval_count = Math.max(1, Math.min(365, Math.floor(Number(intervalCount) || 1)));
			body.local_run_time = localRunTime.length === 5 ? `${localRunTime}:00` : localRunTime;
			if (frequency === 'weekly') {
				body.weekdays = weekdays.length > 0 ? weekdays : [1];
			} else if (frequency === 'monthly') {
				body.day_of_month = Math.max(1, Math.min(31, Math.floor(Number(dayOfMonth) || 1)));
			} else if (frequency === 'yearly') {
				body.month_of_year = Math.max(1, Math.min(12, Math.floor(Number(monthOfYear) || 1)));
				body.day_of_month = Math.max(1, Math.min(31, Math.floor(Number(dayOfMonth) || 1)));
			}
		}

		saving = true;
		try {
			if (editingJob) {
				await api.assistantJobs.update(editingJob.id, editingJob.version, body);
				toast.success('Scheduled job updated.');
			} else {
				await api.assistantJobs.create(body);
				toast.success('Assistant job scheduled.');
			}
			view = 'list';
			editingJob = null;
			await refreshJobs();
		} catch (error) {
			formError = isApiClientError(error)
				? error.message || 'Could not save scheduled job.'
				: 'Could not save scheduled job.';
		} finally {
			saving = false;
		}
	}

	async function handleTogglePause(job: ApiAssistantScheduledJob) {
		if (busyJobId) return;
		busyJobId = job.id;
		const nextStatus = job.status === 'active' ? 'paused' : 'active';
		try {
			await api.assistantJobs.update(job.id, job.version, { status: nextStatus });
			toast.success(nextStatus === 'paused' ? 'Job paused.' : 'Job resumed.');
			await refreshJobs();
		} catch (error) {
			toast.error(
				isApiClientError(error) ? error.message || 'Could not update job.' : 'Could not update job.'
			);
		} finally {
			busyJobId = null;
		}
	}

	async function handleDelete(job: ApiAssistantScheduledJob) {
		if (busyJobId) return;
		busyJobId = job.id;
		try {
			await api.assistantJobs.remove(job.id, job.version);
			toast.success('Scheduled job deleted.');
			if (expandedJobId === job.id) expandedJobId = null;
			await refreshJobs();
		} catch (error) {
			toast.error(
				isApiClientError(error) ? error.message || 'Could not delete job.' : 'Could not delete job.'
			);
		} finally {
			busyJobId = null;
		}
	}

	async function handleRunNow(job: ApiAssistantScheduledJob) {
		if (runningJobId) return;
		runningJobId = job.id;
		try {
			const result = await api.assistantJobs.runNow(job.id);
			if (result.status === 'completed') {
				const via =
					result.email_sent && result.in_app_notified
						? 'Updated in-app and via Agent Email.'
						: result.email_sent
							? 'Sent via Agent Email.'
							: 'Posted in-app update.';
				toast.success(`"${job.name}" finished. ${via}`);
			} else {
				toast.error(result.error_message || `Job finished with status ${result.status}.`);
			}
			await refreshJobs();
			if (expandedJobId === job.id) {
				const detail = await api.assistantJobs.get(job.id);
				jobDetails = { ...jobDetails, [job.id]: detail };
			}
		} catch (error) {
			toast.error(
				isApiClientError(error)
					? error.message || 'Could not run job now.'
					: 'Could not run job now.'
			);
		} finally {
			runningJobId = null;
		}
	}

	function scheduleSummary(job: ApiAssistantScheduledJob): string {
		if (job.schedule_type === 'once') {
			return job.run_at
				? `One-time · ${new Date(job.run_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`
				: 'One-time';
		}
		const timeStr = (job.local_run_time ?? '09:00:00').slice(0, 5);
		const n = job.interval_count > 1 ? `Every ${job.interval_count} ` : 'Every ';
		switch (job.frequency) {
			case 'hourly':
				return job.interval_count > 1
					? `Every ${job.interval_count} hours · ${job.timezone}`
					: `Hourly · ${job.timezone}`;
			case 'daily':
				return `${job.interval_count > 1 ? `Every ${job.interval_count} days` : 'Daily'} at ${timeStr} · ${job.timezone}`;
			case 'weekly': {
				const labels = (job.weekdays ?? [])
					.map((d) => WEEKDAY_OPTIONS.find((w) => w.value === d)?.label ?? '')
					.filter(Boolean)
					.join(', ');
				return `${n}week${job.interval_count > 1 ? 's' : ''}${labels ? ` (${labels})` : ''} at ${timeStr} · ${job.timezone}`;
			}
			case 'monthly':
				return `${job.interval_count > 1 ? `Every ${job.interval_count} months` : 'Monthly'} on day ${job.day_of_month ?? 1} at ${timeStr} · ${job.timezone}`;
			case 'yearly':
				return `${job.interval_count > 1 ? `Every ${job.interval_count} years` : 'Yearly'} at ${timeStr} · ${job.timezone}`;
			default:
				return `Recurring · ${job.timezone}`;
		}
	}

	function deliveryLabel(channel: ApiAssistantJobDeliveryChannel): string {
		switch (channel) {
			case 'auto':
				return agentEmailActive ? 'In-app + Agent email' : 'In-app (+ email when active)';
			case 'in_app':
				return 'In-app only';
			case 'email':
				return 'Agent email';
			case 'both':
				return 'In-app + Agent email';
		}
	}

	function statusBadgeVariant(status: string): 'default' | 'secondary' | 'destructive' | 'outline' {
		switch (status) {
			case 'active':
			case 'completed':
				return 'default';
			case 'failed':
				return 'destructive';
			case 'paused':
				return 'secondary';
			default:
				return 'outline';
		}
	}

	$effect(() => {
		void orgId;
		if (orgId) {
			void refreshJobs();
		}
	});

	$effect(() => {
		if (open && orgId) {
			view = 'list';
			void refreshJobs();
		}
	});
</script>

<Sheet.Root bind:open>
	<Sheet.Content
		side="right"
		class="flex w-full flex-col gap-0 p-0 sm:max-w-lg"
		data-testid="assistant-jobs-drawer"
	>
		<Sheet.Header class="border-b px-5 py-4">
			<div class="flex items-center justify-between gap-2 pr-6">
				<div class="flex items-center gap-2">
					<CalendarClockIcon class="size-4 text-primary" />
					<Sheet.Title class="text-base">Scheduled Assistant Jobs</Sheet.Title>
				</div>
				{#if view === 'list'}
					<Button
						type="button"
						size="sm"
						class="h-7 gap-1 px-2.5 text-xs"
						onclick={resetFormForCreate}
						data-testid="assistant-jobs-new-btn"
					>
						<PlusIcon class="size-3.5" />
						Schedule job
					</Button>
				{:else}
					<Button
						type="button"
						variant="ghost"
						size="sm"
						class="h-7 px-2.5 text-xs"
						onclick={() => {
							view = 'list';
							editingJob = null;
						}}
					>
						Back to list
					</Button>
				{/if}
			</div>
			<Sheet.Description class="text-xs">
				Run AI Assistant prompts automatically on a one-time or recurring schedule.
			</Sheet.Description>
		</Sheet.Header>

		<!-- Agent Email status strip -->
		<div class="flex items-center justify-between gap-2 border-b bg-muted/40 px-5 py-2 text-xs">
			{#if agentEmailActive}
				<span class="flex items-center gap-1.5 text-foreground">
					<MailIcon class="size-3.5 text-emerald-600 dark:text-emerald-400" />
					<span>Agent email active ({agentEmailAddress})</span>
				</span>
			{:else}
				<span class="flex items-center gap-1.5 text-muted-foreground">
					<BellIcon class="size-3.5" />
					<span>In-app updates active (Agent email not provisioned)</span>
				</span>
				{#if canManageIntegrations}
					<a
						href={resolve('/org/integrations')}
						class="shrink-0 font-medium text-primary underline-offset-4 hover:underline"
					>
						Configure
					</a>
				{/if}
			{/if}
		</div>

		<div class="flex-1 overflow-y-auto px-5 py-4">
			{#if view === 'form'}
				<form class="space-y-4" onsubmit={handleSubmit} data-testid="assistant-job-form">
					<div class="space-y-1.5">
						<Label for="job-name">Job name</Label>
						<Input
							id="job-name"
							bind:value={name}
							placeholder="e.g. Weekly overdue invoice briefing"
							maxlength={160}
							required
						/>
					</div>

					<div class="space-y-1.5">
						<Label for="job-prompt">Assistant instructions</Label>
						<Textarea
							id="job-prompt"
							bind:value={prompt}
							rows={4}
							placeholder="Summarize all unpaid/overdue invoices, tasks due this week, and highlight top priorities."
							maxlength={8000}
							required
						/>
					</div>

					<div class="space-y-1.5">
						<Label>Schedule type</Label>
						<div class="grid grid-cols-2 gap-2">
							<Button
								type="button"
								variant={scheduleType === 'recurring' ? 'default' : 'outline'}
								size="sm"
								onclick={() => {
									scheduleType = 'recurring';
									threadMode = 'reuse_thread';
								}}
							>
								Recurring
							</Button>
							<Button
								type="button"
								variant={scheduleType === 'once' ? 'default' : 'outline'}
								size="sm"
								onclick={() => {
									scheduleType = 'once';
									threadMode = 'new_thread';
								}}
							>
								One-time
							</Button>
						</div>
					</div>

					{#if scheduleType === 'once'}
						<div class="space-y-1.5">
							<Label for="job-run-at">Run date & time</Label>
							<Input id="job-run-at" type="datetime-local" bind:value={runAtLocal} required />
						</div>
					{:else}
						<div class="grid grid-cols-2 gap-3">
							<div class="space-y-1.5">
								<Label for="job-frequency">Frequency</Label>
								<select
									id="job-frequency"
									bind:value={frequency}
									class="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs"
								>
									<option value="hourly">Hourly</option>
									<option value="daily">Daily</option>
									<option value="weekly">Weekly</option>
									<option value="monthly">Monthly</option>
									<option value="yearly">Yearly</option>
								</select>
							</div>
							<div class="space-y-1.5">
								<Label for="job-interval">Every N</Label>
								<Input
									id="job-interval"
									type="number"
									min={1}
									max={365}
									bind:value={intervalCount}
								/>
							</div>
						</div>

						{#if frequency === 'weekly'}
							<div class="space-y-1.5">
								<Label>Days of week</Label>
								<div class="flex flex-wrap gap-1.5">
									{#each WEEKDAY_OPTIONS as day (day.value)}
										<button
											type="button"
											onclick={() => toggleWeekday(day.value)}
											class={cn(
												'rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
												weekdays.includes(day.value)
													? 'border-primary bg-primary text-primary-foreground'
													: 'border-input bg-background text-muted-foreground hover:bg-muted'
											)}
										>
											{day.label}
										</button>
									{/each}
								</div>
							</div>
						{:else if frequency === 'monthly'}
							<div class="space-y-1.5">
								<Label for="job-dom">Day of month (1–31)</Label>
								<Input id="job-dom" type="number" min={1} max={31} bind:value={dayOfMonth} />
							</div>
						{:else if frequency === 'yearly'}
							<div class="grid grid-cols-2 gap-3">
								<div class="space-y-1.5">
									<Label for="job-moy">Month (1–12)</Label>
									<Input id="job-moy" type="number" min={1} max={12} bind:value={monthOfYear} />
								</div>
								<div class="space-y-1.5">
									<Label for="job-yearly-dom">Day (1–31)</Label>
									<Input
										id="job-yearly-dom"
										type="number"
										min={1}
										max={31}
										bind:value={dayOfMonth}
									/>
								</div>
							</div>
						{/if}

						<div class="grid grid-cols-2 gap-3">
							<div class="space-y-1.5">
								<Label for="job-time">Run time</Label>
								<Input id="job-time" type="time" bind:value={localRunTime} required />
							</div>
							<div class="space-y-1.5">
								<Label for="job-tz">Timezone (IANA)</Label>
								<Input id="job-tz" bind:value={jobTimezone} placeholder="Europe/London" required />
							</div>
						</div>
					{/if}

					<div class="space-y-1.5">
						<Label for="job-delivery">How to update you</Label>
						<select
							id="job-delivery"
							bind:value={deliveryChannel}
							class="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs"
						>
							<option value="auto">
								In-app message + Agent email (when provisioned) — Recommended
							</option>
							<option value="in_app">In-app message & notification only</option>
							<option value="email">
								Agent email only (falls back to in-app if unavailable)
							</option>
							<option value="both">Both in-app & Agent email</option>
						</select>
					</div>

					<div class="space-y-1.5">
						<Label for="job-thread-mode">Conversation history</Label>
						<select
							id="job-thread-mode"
							bind:value={threadMode}
							class="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs"
						>
							<option value="reuse_thread">Reuse one Assistant thread across runs</option>
							<option value="new_thread">Create a new Assistant thread per run</option>
						</select>
					</div>

					{#if formError}
						<p class="text-xs text-destructive" role="alert">{formError}</p>
					{/if}

					<div class="flex items-center justify-end gap-2 pt-2">
						<Button
							type="button"
							variant="outline"
							size="sm"
							onclick={() => {
								view = 'list';
								editingJob = null;
							}}
						>
							Cancel
						</Button>
						<Button type="submit" size="sm" disabled={saving}>
							{saving ? 'Saving…' : editingJob ? 'Save changes' : 'Create schedule'}
						</Button>
					</div>
				</form>
			{:else if loading && jobs.length === 0}
				<p class="py-8 text-center text-sm text-muted-foreground">Loading scheduled jobs…</p>
			{:else if loadError}
				<p class="py-6 text-center text-sm text-destructive" role="alert">{loadError}</p>
			{:else if jobs.length === 0}
				<div class="flex flex-col items-center gap-3 py-10 text-center">
					<CalendarClockIcon class="size-8 text-muted-foreground/60" />
					<div class="space-y-1">
						<p class="text-sm font-medium">No scheduled jobs yet</p>
						<p class="max-w-xs text-xs text-muted-foreground">
							Schedule one-time checks or recurring briefings—or just ask the Assistant in chat
							(e.g. “Every Monday at 8:30am summarize overdue invoices”).
						</p>
					</div>
					<Button type="button" size="sm" class="mt-1 gap-1.5" onclick={resetFormForCreate}>
						<PlusIcon class="size-3.5" />
						Schedule your first job
					</Button>
				</div>
			{:else}
				<ul class="m-0 list-none space-y-3 p-0">
					{#each jobs as job (job.id)}
						<li class="rounded-lg border bg-card p-3.5 shadow-2xs" data-testid="assistant-job-card">
							<div class="flex items-start justify-between gap-2">
								<div class="min-w-0 flex-1">
									<div class="flex flex-wrap items-center gap-1.5">
										<p class="truncate text-sm font-semibold">{job.name}</p>
										<Badge variant={statusBadgeVariant(job.status)} class="text-[10px] capitalize">
											{job.status}
										</Badge>
									</div>
									<p class="mt-0.5 text-xs text-muted-foreground">{scheduleSummary(job)}</p>
								</div>
							</div>

							<p class="mt-2 line-clamp-2 text-xs text-foreground/85">{job.prompt}</p>

							<div
								class="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground"
							>
								<span>Delivery: {deliveryLabel(job.delivery_channel)}</span>
								{#if job.next_run_at && job.status === 'active'}
									<span>
										Next: {new Date(job.next_run_at).toLocaleString(undefined, {
											dateStyle: 'short',
											timeStyle: 'short'
										})}
									</span>
								{/if}
								{#if job.run_count > 0}
									<span>Runs: {job.run_count}</span>
								{/if}
							</div>

							{#if job.last_error_message}
								<p class="mt-1.5 rounded bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
									{job.last_error_message}
								</p>
							{/if}

							<div class="mt-3 flex flex-wrap items-center gap-1.5 border-t pt-2.5">
								<Button
									type="button"
									variant="outline"
									size="sm"
									class="h-7 gap-1 px-2 text-xs"
									disabled={runningJobId === job.id || busyJobId === job.id}
									onclick={() => void handleRunNow(job)}
								>
									<PlayIcon class="size-3" />
									{runningJobId === job.id ? 'Running…' : 'Run now'}
								</Button>

								{#if job.status === 'active' || job.status === 'paused'}
									<Button
										type="button"
										variant="ghost"
										size="sm"
										class="h-7 gap-1 px-2 text-xs"
										disabled={busyJobId === job.id}
										onclick={() => void handleTogglePause(job)}
									>
										{#if job.status === 'active'}
											<PauseIcon class="size-3" />
											Pause
										{:else}
											<PlayIcon class="size-3" />
											Resume
										{/if}
									</Button>
								{/if}

								<Button
									type="button"
									variant="ghost"
									size="sm"
									class="h-7 gap-1 px-2 text-xs"
									onclick={() => openFormForEdit(job)}
								>
									<PencilIcon class="size-3" />
									Edit
								</Button>

								{#if job.assistant_thread_id && onOpenThread}
									<Button
										type="button"
										variant="ghost"
										size="sm"
										class="h-7 gap-1 px-2 text-xs"
										onclick={() => {
											open = false;
											onOpenThread?.(job.assistant_thread_id!);
										}}
									>
										<ExternalLinkIcon class="size-3" />
										Thread
									</Button>
								{/if}

								<Button
									type="button"
									variant="ghost"
									size="sm"
									class="h-7 gap-1 px-2 text-xs"
									onclick={() => void toggleExpandHistory(job.id)}
								>
									{#if expandedJobId === job.id}
										<ChevronUpIcon class="size-3" />
									{:else}
										<ChevronDownIcon class="size-3" />
									{/if}
									History
								</Button>

								<Button
									type="button"
									variant="ghost"
									size="sm"
									class="ml-auto h-7 px-2 text-xs text-muted-foreground hover:text-destructive"
									disabled={busyJobId === job.id}
									onclick={() => void handleDelete(job)}
									aria-label="Delete scheduled job"
								>
									<Trash2Icon class="size-3" />
								</Button>
							</div>

							{#if expandedJobId === job.id}
								{@const detail = jobDetails[job.id]}
								<div class="mt-2.5 border-t pt-2.5">
									{#if loadingDetailId === job.id && !detail}
										<p class="text-xs text-muted-foreground">Loading runs…</p>
									{:else if !detail || detail.runs.length === 0}
										<p class="text-xs text-muted-foreground">No runs recorded yet.</p>
									{:else}
										<ul class="m-0 list-none space-y-2 p-0">
											{#each detail.runs.slice(0, 8) as run (run.id)}
												<li class="rounded-md bg-muted/40 p-2 text-xs">
													<div class="flex items-center justify-between gap-2">
														<div class="flex items-center gap-1.5">
															<Badge
																variant={statusBadgeVariant(run.status)}
																class="text-[10px] capitalize"
															>
																{run.status}
															</Badge>
															<span class="text-[11px] text-muted-foreground">
																{new Date(run.started_at).toLocaleString(undefined, {
																	dateStyle: 'short',
																	timeStyle: 'short'
																})}
															</span>
														</div>
														{#if run.assistant_thread_id && onOpenThread}
															<button
																type="button"
																class="text-[11px] font-medium text-primary hover:underline"
																onclick={() => {
																	open = false;
																	onOpenThread?.(run.assistant_thread_id!);
																}}
															>
																Open thread
															</button>
														{/if}
													</div>
													{#if run.summary_preview}
														<p class="mt-1 line-clamp-2 text-[11px] text-foreground/85">
															{run.summary_preview}
														</p>
													{/if}
													{#if run.error_message}
														<p class="mt-1 text-[11px] text-destructive">{run.error_message}</p>
													{/if}
													{#if run.delivery_warning}
														<p class="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
															{run.delivery_warning}
														</p>
													{/if}
													<div
														class="mt-1 flex items-center gap-2 text-[10px] text-muted-foreground"
													>
														{#if run.in_app_notified}
															<span>In-app notified</span>
														{/if}
														{#if run.email_sent}
															<span>Email sent</span>
														{/if}
														<span class="capitalize">{run.trigger}</span>
													</div>
												</li>
											{/each}
										</ul>
									{/if}
								</div>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	</Sheet.Content>
</Sheet.Root>
